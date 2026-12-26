mod bridge;
#[cfg(any(target_os = "android", target_os = "ios"))]
mod mobile;

use bridge::{Bridge, Config};
use iroh::{EndpointId, RelayUrl, SecretKey};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{collections::BTreeSet, sync::OnceLock, time::Duration};
use tokio::{
    runtime::{Builder, Runtime},
    sync::Mutex,
    task::JoinSet,
};

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", rename_all_fields = "camelCase")]
enum Command {
    Id {
        secret: String,
    },
    Sync {
        secret: String,
        relay_url: String,
        quic_port: Option<u16>,
        target_port: Option<u16>,
        #[serde(default)]
        allow: Vec<String>,
        peers: Vec<String>,
    },
    NetworkChange,
    Stop,
}

fn key(input: &str) -> Result<SecretKey, &'static str> {
    let mut bytes = [0; 32];
    hex::decode_to_slice(input, &mut bytes).map_err(|_| "invalid key")?;
    Ok(SecretKey::from_bytes(&bytes))
}

fn ids(values: Vec<String>) -> BTreeSet<EndpointId> {
    // A malformed public key disables just that peer, never the rest of the group.
    values.into_iter().filter_map(|s| s.parse().ok()).collect()
}

static RUNTIME: OnceLock<Runtime> = OnceLock::new();
static ACTIVE: Mutex<Option<(Bridge, JoinSet<()>)>> = Mutex::const_new(None);

async fn execute(cmd: Command) -> Result<Value, &'static str> {
    let mut active = ACTIVE.lock().await;
    match cmd {
        Command::Id { secret } => return Ok(json!({"id":key(&secret)?.public().to_string()})),
        Command::Sync {
            secret,
            relay_url,
            quic_port,
            target_port,
            allow,
            peers,
        } => {
            let secret = key(&secret)?;
            let relay: RelayUrl = relay_url.parse().map_err(|_| "invalid relay")?;
            if relay.scheme() != "https"
                || relay.path() != "/"
                || relay.query().is_some()
                || relay.fragment().is_some()
                || !relay.username().is_empty()
                || relay.password().is_some()
                || !matches!(quic_port, None | Some(7842))
                || target_port == Some(0)
            {
                return Err("invalid relay configuration");
            }
            let config = Config {
                id: secret.public(),
                relay,
                quic_port,
                target: target_port,
            };
            let (allow, peers) = (ids(allow), ids(peers));
            if active.as_ref().is_none_or(|(old, _)| old.config != config) {
                *active = None;
                *active = Some((Bridge::bind(config, secret).await?, JoinSet::new()));
            }
            let (bridge, timer) = active.as_mut().ok_or("endpoint unavailable")?;
            let ports = bridge.sync(allow, peers).await;
            // Only a fresh, authorized directory refresh extends the lease. Stop even if
            // the parent is suspended or can no longer reach the registry.
            timer.shutdown().await;
            timer.spawn(async {
                tokio::time::sleep(Duration::from_secs(180)).await;
                *ACTIVE.lock().await = None;
            });
            return Ok(json!({"ports":ports,"paths":bridge.paths()}));
        }
        Command::NetworkChange => {
            if let Some((bridge, _)) = active.as_ref() {
                bridge.endpoint.network_change().await;
            }
        }
        Command::Stop => *active = None,
    }
    Ok(json!({"ok":true}))
}

/// The desktop parent uses JSON lines over stdio. Mobile calls the same commands in process.
pub fn request(input: &str) -> String {
    let runtime = RUNTIME.get_or_init(|| {
        Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .expect("iroh runtime")
    });
    let response = serde_json::from_str(input)
        .map_err(|_| "invalid command")
        .and_then(|cmd| runtime.block_on(execute(cmd)));
    response
        .unwrap_or_else(|error| json!({"error":error}))
        .to_string()
}
