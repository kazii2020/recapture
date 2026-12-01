//! অডিও ডিভাইসের তালিকা আর সেভ করা ডিভাইস খুঁজে বের করা।

use cpal::traits::{DeviceTrait, HostTrait};
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioDeviceInfo {
    /// Windows-এর স্থায়ী ID (রিস্টার্টের পরেও একই থাকে)
    pub id: String,
    pub name: String,
    pub is_default: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioDevices {
    pub inputs: Vec<AudioDeviceInfo>,
    /// সিস্টেম সাউন্ড এই ডিভাইস থেকে ধরা হবে (ডিফল্ট স্পিকার/হেডফোন)
    pub output: Option<AudioDeviceInfo>,
}

pub fn info(device: &cpal::Device, default_id: Option<&str>) -> Option<AudioDeviceInfo> {
    let id = device.id().ok()?.to_string();
    Some(AudioDeviceInfo {
        is_default: default_id == Some(id.as_str()),
        name: device.to_string(),
        id,
    })
}

pub fn list() -> AudioDevices {
    let host = cpal::default_host();
    let default_in = host
        .default_input_device()
        .and_then(|d| d.id().ok())
        .map(|id| id.to_string());

    let inputs = host
        .input_devices()
        .map(|devs| {
            devs.filter_map(|d| info(&d, default_in.as_deref()))
                .collect()
        })
        .unwrap_or_default();

    let output = host.default_output_device().and_then(|d| {
        let id = d.id().ok().map(|i| i.to_string());
        info(&d, id.as_deref())
    });

    AudioDevices { inputs, output }
}

/// সেভ করা ID দিয়ে মাইক খোঁজা। না পেলে ডিফল্ট মাইক, আর `fell_back = true`।
pub fn find_input(id: Option<&str>) -> (Option<cpal::Device>, bool) {
    let host = cpal::default_host();
    if let Some(id) = id {
        let found = id
            .parse::<cpal::DeviceId>()
            .ok()
            .and_then(|parsed| host.device_by_id(&parsed));
        if let Some(d) = found {
            return (Some(d), false);
        }
        return (host.default_input_device(), true);
    }
    (host.default_input_device(), false)
}

pub fn default_output() -> Option<cpal::Device> {
    cpal::default_host().default_output_device()
}
