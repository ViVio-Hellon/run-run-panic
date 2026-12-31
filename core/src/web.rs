//! ブラウザ版の待ち受け（Axum・127.0.0.1 のポート0）。中身は `router::handle` に渡すだけ
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::body::{to_bytes, Body};
use axum::extract::Request;
use axum::http::{header, Response, StatusCode};

use crate::router::{self, App, Reply};
use crate::{control, http, logging};

fn send(r: Reply, length: usize) -> Response<Body> {
    let mut b = Response::builder().status(StatusCode::from_u16(r.status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR));
    for (k, v) in r.headers {
        b = b.header(k, v);
    }
    // 1要求ごとに閉じる（つながったままの接続を残さない）
    b.header(header::CONTENT_LENGTH, length).header(header::CONNECTION, "close").header(header::SERVER, "LocalAppServer")
        .body(Body::from(r.body)).unwrap()
}

async fn serve(app: Arc<App>, req: Request) -> Response<Body> {
    let (head, body) = req.into_parts();
    if !matches!(head.method.as_str(), "GET" | "HEAD" | "POST") {
        return Response::builder().status(StatusCode::NOT_IMPLEMENTED).header(header::CONNECTION, "close").body(Body::empty()).unwrap();
    }
    let declared = head.headers.get(header::CONTENT_LENGTH).and_then(|v| v.to_str().ok()?.parse::<usize>().ok()).unwrap_or(0);
    let body = if declared > router::MAX_BODY_BYTES { None } else { to_bytes(body, router::MAX_BODY_BYTES).await.ok() };
    let answer = match body {
        None => router::too_large(),
        Some(body) => tokio::task::spawn_blocking(move || {
            let headers: Vec<_> = head.headers.iter().filter_map(|(k, v)| Some((k.to_string(), v.to_str().ok()?.to_string()))).collect();
            let target = head.uri.path_and_query().map_or("/", |p| p.as_str());
            router::handle(&app, &router::Request { method: head.method.as_str(), target, headers: &headers, body: &body }, true)
        }).await.unwrap_or_else(|e| {
            logging::error("web", &format!("要求の処理に失敗しました: {e}"));
            router::broken()
        }),
    };
    let length = answer.body.len();
    send(answer, length)
}

/// 自分の待ち受けが答えるまで確かめる。セキュリティ製品に止められていれば理由を返す
fn confirm(port: u16) -> Result<(), String> {
    let end = Instant::now() + Duration::from_secs(15);
    while http::health(port).is_none() {
        if Instant::now() > end {
            return Err(format!("127.0.0.1:{port} に接続できません。セキュリティ製品がローカル通信を止めていないか確認してください。"));
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    Ok(())
}

/// ブラウザ版を動かす（始められなければ理由。始めたら、終わるときにプロセスごと終わる）
pub fn run(app: Arc<App>, on_ready: impl FnOnce(&str)) -> Result<(), String> {
    let rt = tokio::runtime::Runtime::new().map_err(|e| e.to_string())?;
    rt.block_on(async {
        // 連携契約 v1 §4: OS に選ばせた待ち受けを、そのままサーバーへ渡す
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.map_err(|e| format!("待ち受けを始められません: {e}"))?;
        let port = listener.local_addr().map_err(|e| e.to_string())?.port();
        app.port.store(port, Ordering::SeqCst);
        let state = app.clone();
        let routes = axum::Router::new().fallback(move |req: Request| serve(state.clone(), req));
        let mut serving = tokio::spawn(async move { axum::serve(listener, routes).await });
        tokio::task::spawn_blocking(move || confirm(port)).await.map_err(|e| e.to_string())??;
        let url = format!("http://127.0.0.1:{port}/");
        logging::info("server", &format!("待ち受け開始: {url}"));
        control::ready(&url);
        on_ready(&url);
        tokio::select! {
            _ = tokio::signal::ctrl_c() => control::request_exit("Ctrl+C"),
            r = &mut serving => return Err(format!("待ち受けが止まりました: {r:?}")),
        }
        std::future::pending::<()>().await;
        Ok(())
    })
}
