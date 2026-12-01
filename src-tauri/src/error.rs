use serde::Serialize;

/// UI-তে পাঠানো error। `code` দেখে frontend বাংলা/ইংরেজি বার্তা দেখায়,
/// `detail`-এ টেকনিক্যাল বিস্তারিত থাকে ("বিস্তারিত" অংশে দেখানোর জন্য)।
#[derive(Debug, Clone, Serialize)]
pub struct AppError {
    pub code: &'static str,
    pub detail: String,
}

impl AppError {
    pub fn new(code: &'static str, detail: impl Into<String>) -> Self {
        Self {
            code,
            detail: detail.into(),
        }
    }

    pub fn internal(detail: impl ToString) -> Self {
        Self::new("internal", detail.to_string())
    }
}

pub type AppResult<T> = Result<T, AppError>;
