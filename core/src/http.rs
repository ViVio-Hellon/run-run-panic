//! 127.0.0.1 への小さな問い合わせ（プロキシを通さない）。起動の確認と、前の版への停止の頼みに使う
use std::io::{Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::time::Duration;

use serde_json::Value;

/// 応答の (状態番号, 本文の JSON)。つながらない・JSON でないなら None
pub fn call(port: u16, method: &str, path: &str, token: &str, body: &str, limit: Duration) -> Option<(u16, Value)> {
    let mut s = TcpStream::connect_timeout(&SocketAddr::from((Ipv4Addr::LOCALHOST, port)), limit).ok()?;
    s.set_read_timeout(Some(limit)).ok()?;
    s.set_write_timeout(Some(limit)).ok()?;
    let request = format!("{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nX-App-Token: {token}\r\n\
                           Content-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
    s.write_all(request.as_bytes()).ok()?;
    let mut got = Vec::new();
    s.take(1 << 20).read_to_end(&mut got).ok()?;
    let text = String::from_utf8(got).ok()?;
    let (head, payload) = text.split_once("\r\n\r\n")?;
    Some((head.split(' ').nth(1)?.parse().ok()?, serde_json::from_str(payload).ok()?))
}

/// この番号で、このアプリが答えるか
pub fn health(port: u16) -> Option<Value> {
    let (_, v) = call(port, "GET", "/api/health", "", "", Duration::from_millis(1500))?;
    (v["app_id"] == crate::APP_ID).then_some(v)
}
