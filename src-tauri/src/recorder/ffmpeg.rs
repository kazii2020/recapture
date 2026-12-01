//! FFmpeg sidecar খুঁজে বের করা ও চালানোর helper।

use std::io::Read;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use crate::error::{AppError, AppResult};

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Tauri sidecar (`externalBin`) build-এর সময় মূল exe-এর পাশে `ffmpeg.exe` নামে কপি হয়।
pub fn ffmpeg_path() -> AppResult<PathBuf> {
    // test বা development-এ অন্য FFmpeg ব্যবহার করতে চাইলে
    if let Some(p) = std::env::var_os("RECAPTURE_FFMPEG").map(PathBuf::from) {
        if p.exists() {
            return Ok(p);
        }
    }
    let exe = std::env::current_exe().map_err(AppError::internal)?;
    let dir = exe
        .parent()
        .ok_or_else(|| AppError::internal("exe folder not found"))?;
    let path = dir.join(if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" });
    if path.exists() {
        Ok(path)
    } else {
        Err(AppError::new("ffmpeg_missing", path.display().to_string()))
    }
}

/// কনসোল উইন্ডো ছাড়া FFmpeg কমান্ড।
pub fn command() -> AppResult<Command> {
    let mut cmd = Command::new(ffmpeg_path()?);
    cmd.arg("-hide_banner");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    Ok(cmd)
}

/// পেছনের কাজের জন্য FFmpeg: Windows-এ "below normal" priority, তাই রেকর্ডিং আর অন্য অ্যাপ
/// সবসময় আগে CPU পায় (রেকর্ডিং কখনো এর জন্য আটকাবে না)।
pub fn background_command() -> AppResult<Command> {
    let mut cmd = command()?;
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const BELOW_NORMAL_PRIORITY_CLASS: u32 = 0x0000_4000;
        cmd.creation_flags(CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS);
    }
    Ok(cmd)
}

pub struct RunOutput {
    pub success: bool,
    pub elapsed: Duration,
    pub stdout: String,
    pub stderr: String,
}

/// ছোট FFmpeg কাজ চালানো (টেস্ট, concat)। সময় পেরিয়ে গেলে জোর করে বন্ধ।
pub fn run(args: &[String], timeout: Duration) -> AppResult<RunOutput> {
    run_with(command()?, args, timeout)
}

/// একই কাজ, তবে নিজের বানানো কমান্ড দিয়ে (যেমন `background_command()`)।
pub fn run_with(mut cmd: Command, args: &[String], timeout: Duration) -> AppResult<RunOutput> {
    let mut child = cmd
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| AppError::new("ffmpeg_spawn_failed", e.to_string()))?;
    bind_to_app_lifetime(&child);

    let mut out = child.stdout.take().expect("stdout piped");
    let mut err = child.stderr.take().expect("stderr piped");
    let t_out = std::thread::spawn(move || read_lossy(&mut out));
    let t_err = std::thread::spawn(move || read_lossy(&mut err));

    let start = Instant::now();
    let status = loop {
        if let Some(status) = child.try_wait().map_err(AppError::internal)? {
            break Some(status);
        }
        if start.elapsed() > timeout {
            let _ = child.kill();
            let _ = child.wait();
            break None;
        }
        std::thread::sleep(Duration::from_millis(30));
    };

    Ok(RunOutput {
        success: status.map(|s| s.success()).unwrap_or(false),
        elapsed: start.elapsed(),
        stdout: t_out.join().unwrap_or_default(),
        stderr: t_err.join().unwrap_or_default(),
    })
}

fn read_lossy(r: &mut impl Read) -> String {
    let mut buf = Vec::new();
    let _ = r.read_to_end(&mut buf);
    String::from_utf8_lossy(&buf).into_owned()
}

/// লেখার শেষ `n` লাইন (error বার্তায় দেখানোর জন্য)।
pub fn tail(text: &str, n: usize) -> String {
    let lines: Vec<&str> = text.lines().filter(|l| !l.trim().is_empty()).collect();
    lines[lines.len().saturating_sub(n)..].join("\n")
}

/// অ্যাপ ক্র্যাশ বা হঠাৎ বন্ধ হলে FFmpeg যেন পেছনে চলতে না থাকে:
/// সব child process একটা Windows Job Object-এ রাখা হয় (KILL_ON_JOB_CLOSE)।
#[cfg(windows)]
pub fn bind_to_app_lifetime(child: &Child) {
    use std::os::windows::io::AsRawHandle;
    use std::sync::OnceLock;
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };

    static JOB: OnceLock<usize> = OnceLock::new();
    let job = *JOB.get_or_init(|| unsafe {
        let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if job.is_null() {
            return 0;
        }
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            &info as *const _ as *const core::ffi::c_void,
            std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        );
        // handle ইচ্ছা করে খোলা রাখা হয়েছে: আমাদের process বন্ধ হলে Windows নিজেই বন্ধ করবে
        job as usize
    });
    if job != 0 {
        unsafe {
            AssignProcessToJobObject(job as _, child.as_raw_handle() as _);
        }
    }
}

#[cfg(not(windows))]
pub fn bind_to_app_lifetime(_child: &Child) {}

/// ভিডিওর দৈর্ঘ্য (ms), `ffmpeg -i`-এর "Duration: 00:01:21.59" লাইন থেকে
pub fn probe_duration_ms(path: &std::path::Path) -> Option<u64> {
    let out = run(&["-i".into(), path.to_string_lossy().into_owned()], Duration::from_secs(15)).ok()?;
    parse_duration_ms(&out.stderr)
}

pub fn parse_duration_ms(text: &str) -> Option<u64> {
    let rest = text.split("Duration:").nth(1)?;
    let stamp = rest.trim_start().split(',').next()?.trim();
    let mut parts = stamp.split(':');
    let h: f64 = parts.next()?.parse().ok()?;
    let m: f64 = parts.next()?.parse().ok()?;
    let s: f64 = parts.next()?.parse().ok()?;
    Some(((h * 3600.0 + m * 60.0 + s) * 1000.0).round() as u64)
}

/// "Stream #0:0 ... Video: h264 ..., 1920x1020 [SAR 1:1 ...]" থেকে মাপ
pub fn parse_video_size(text: &str) -> Option<(u32, u32)> {
    let line = text.lines().find(|l| l.contains("Stream #") && l.contains("Video:"))?;
    line.split(|c: char| c == ',' || c == ' ').find_map(|part| {
        let (w, h) = part.split_once('x')?;
        let (w, h) = (w.parse::<u32>().ok()?, h.parse::<u32>().ok()?);
        (w >= 16 && h >= 16).then_some((w, h))
    })
}

#[cfg(test)]
mod tests {
    #[test]
    fn parses_video_size() {
        let t = "  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p(tv, bt709, progressive), 1920x1020 [SAR 1:1 DAR 32:17], 305 kb/s, 30 fps";
        assert_eq!(super::parse_video_size(t), Some((1920, 1020)));
        assert_eq!(super::parse_video_size("Stream #0:1: Audio: aac, 48000 Hz"), None);
    }

    #[test]
    fn parses_duration() {
        let t = "Input #0, mov,mp4\n  Duration: 00:01:21.59, start: 0.000000, bitrate: 1237 kb/s";
        assert_eq!(super::parse_duration_ms(t), Some(81_590));
        assert_eq!(super::parse_duration_ms("Duration: N/A, bitrate"), None);
    }
}
