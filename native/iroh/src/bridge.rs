use iroh::{
    Endpoint, EndpointAddr, EndpointId, RelayMode, RelayUrl, SecretKey,
    endpoint::{QuicTransportConfig, WeakConnectionHandle, presets},
};
use iroh_relay::{RelayConfig, RelayMap, RelayQuicConfig};
use std::{
    collections::{BTreeMap, BTreeSet},
    net::Ipv4Addr,
    sync::Arc,
    time::Duration,
};
use tokio::{
    net::{TcpListener, TcpStream},
    sync::{Mutex, watch},
    task::JoinSet,
    time::timeout,
};

const ALPN: &[u8] = b"edoc-3t/http/1";
const DIAL: Duration = Duration::from_secs(4);
const MAX_STREAMS: usize = 64;

#[cfg(test)]
mod tests;

// The RPC heartbeat closes the socket after 15s. Retire a blackholed UDP path
// early enough to retransmit on the relay before the application reconnects.
fn transport_config() -> QuicTransportConfig {
    QuicTransportConfig::builder()
        .default_path_keep_alive_interval(Duration::from_secs(2))
        .default_path_max_idle_timeout(Duration::from_secs(6))
        .build()
}

#[derive(PartialEq)]
pub struct Config {
    pub id: EndpointId,
    pub relay: RelayUrl,
    pub quic_port: Option<u16>,
    pub target: Option<u16>,
}

// Dropping the owner aborts its listeners and all their child streams. In particular, removing
// a device must close established QUIC paths even when no relay is carrying traffic anymore.
pub struct Bridge {
    pub config: Config,
    pub endpoint: Endpoint,
    allow: watch::Sender<BTreeSet<EndpointId>>,
    _inbound: JoinSet<()>,
    routes: BTreeMap<EndpointId, Route>,
}

type Current = Arc<Mutex<Option<WeakConnectionHandle>>>;

struct Route {
    port: u16,
    current: Current,
    _listener: JoinSet<()>,
}

impl Bridge {
    pub async fn bind(config: Config, secret: SecretKey) -> Result<Self, &'static str> {
        let relay = RelayConfig::new(
            config.relay.clone(),
            config.quic_port.map(RelayQuicConfig::new),
        );
        let mut builder = Endpoint::builder(presets::Minimal)
            .transport_config(transport_config())
            .dns_resolver(
                iroh::dns::DnsResolver::builder()
                    .with_system_defaults()
                    .disable_fallback()
                    .build(),
            )
            .secret_key(secret)
            .relay_mode(RelayMode::Custom(RelayMap::from(relay)));
        if config.target.is_some() {
            builder = builder.alpns(vec![ALPN.to_vec()]);
        }
        let endpoint = builder.bind().await.map_err(|_| "bind failed")?;
        Ok(Self::new(config, endpoint))
    }

    fn new(config: Config, endpoint: Endpoint) -> Self {
        let (allow, rx) = watch::channel(BTreeSet::new());
        let mut inbound = JoinSet::new();
        if let Some(port) = config.target {
            inbound.spawn(accept_peers(endpoint.clone(), port, rx));
        }
        Self {
            config,
            endpoint,
            allow,
            _inbound: inbound,
            routes: BTreeMap::new(),
        }
    }

    pub async fn sync(
        &mut self,
        allow: BTreeSet<EndpointId>,
        peers: BTreeSet<EndpointId>,
    ) -> BTreeMap<String, u16> {
        self.allow.send_replace(allow);
        self.routes.retain(|id, _| peers.contains(id));
        for id in peers {
            if id == self.endpoint.id() || self.routes.contains_key(&id) {
                continue;
            }
            let Ok(listener) = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await else {
                continue;
            };
            let Ok(addr) = listener.local_addr() else {
                continue;
            };
            let peer = EndpointAddr::new(id).with_relay_url(self.config.relay.clone());
            let mut owner = JoinSet::new();
            let current = Current::default();
            owner.spawn(forward(
                listener,
                self.endpoint.clone(),
                peer,
                current.clone(),
            ));
            self.routes.insert(
                id,
                Route {
                    port: addr.port(),
                    current,
                    _listener: owner,
                },
            );
        }
        self.routes
            .iter()
            .map(|(id, route)| (id.to_string(), route.port))
            .collect()
    }

    pub fn paths(&self) -> BTreeMap<String, serde_json::Value> {
        self.routes
            .iter()
            .filter_map(|(id, route)| {
                let conn = route.current.try_lock().ok()?.as_ref()?.upgrade()?;
                if conn.close_reason().is_some() {
                    return None;
                }
                let paths = conn.paths();
                let selected = paths.iter().find(|p| p.is_selected())?;
                let kind = if selected.is_ip() { "direct" } else { "relay" };
                Some((
                    id.to_string(),
                    serde_json::json!({"kind":kind,"rttMs":selected.rtt().as_millis()}),
                ))
            })
            .collect()
    }
}

async fn accept_peers(endpoint: Endpoint, port: u16, allow: watch::Receiver<BTreeSet<EndpointId>>) {
    let mut tasks = JoinSet::new();
    loop {
        tokio::select! {
            Some(_) = tasks.join_next(), if !tasks.is_empty() => {},
            incoming = endpoint.accept() => {
                let Some(incoming) = incoming else { break };
                if tasks.len() >= MAX_STREAMS { incoming.refuse(); continue; }
                let mut acl = allow.clone();
                tasks.spawn(async move {
                    let Ok(Ok(conn)) = timeout(DIAL, async { incoming.await }).await else { return };
                    let id = conn.remote_id();
                    if !acl.borrow().contains(&id) { conn.close(1u32.into(), b"denied"); return; }
                    let mut streams = JoinSet::new();
                    loop {
                        tokio::select! {
                            _ = acl.wait_for(|current| !current.contains(&id)) => {
                                conn.close(1u32.into(), b"revoked");
                                return;
                            }
                            Some(_) = streams.join_next(), if !streams.is_empty() => {},
                            stream = conn.accept_bi(), if streams.len() < MAX_STREAMS => {
                                let Ok((send, recv)) = stream else { return };
                                streams.spawn(async move {
                                    // Only the fixed remote-auth listener. The peer never supplies a host or port.
                                    if let Ok(mut local) = TcpStream::connect((Ipv4Addr::LOCALHOST,port)).await {
                                        let _ = tokio::io::copy_bidirectional(&mut local, &mut tokio::io::join(recv,send)).await;
                                    }
                                });
                            }
                        }
                    }
                });
            }
        }
    }
}

async fn forward(listener: TcpListener, endpoint: Endpoint, peer: EndpointAddr, current: Current) {
    let mut tasks = JoinSet::new();
    loop {
        tokio::select! {
            Some(_) = tasks.join_next(), if !tasks.is_empty() => {},
            client = listener.accept(), if tasks.len() < MAX_STREAMS => {
                let Ok((mut tcp, _)) = client else { break };
                let (slot, ep, remote) = (current.clone(),endpoint.clone(),peer.clone());
                tasks.spawn(async move {
                    let stream = timeout(DIAL, async {
                        let mut cached = slot.lock().await;
                        let connection = match cached.as_ref().and_then(WeakConnectionHandle::upgrade) {
                            Some(conn) if conn.close_reason().is_none() => conn,
                            _ => {
                                let conn = ep.connect(remote, ALPN).await.ok()?;
                                *cached = Some(conn.weak_handle());
                                conn
                            }
                        };
                        drop(cached);
                        let (send, recv) = connection.open_bi().await.ok()?;
                        Some((connection,send,recv))
                    }).await;
                    if let Ok(Some((_connection,send,recv))) = stream {
                        let _ = tokio::io::copy_bidirectional(&mut tcp, &mut tokio::io::join(recv,send)).await;
                    }
                });
            }
        }
    }
}
