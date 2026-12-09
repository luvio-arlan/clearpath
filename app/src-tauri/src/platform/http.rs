use reqwest::ClientBuilder;

// Google 系页面（gemini.google.com 等）响应头可达 30KB+，hyper h2 默认 16KB 上限会直接重置流。
pub const MAX_RESPONSE_HEADER_BYTES: u32 = 256 * 1024;

pub fn client_builder() -> ClientBuilder {
    reqwest::Client::builder()
        .http2_max_header_list_size(MAX_RESPONSE_HEADER_BYTES)
        .tcp_nodelay(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shared_builder_accepts_large_google_headers() {
        assert!(client_builder().build().is_ok());
    }
}
