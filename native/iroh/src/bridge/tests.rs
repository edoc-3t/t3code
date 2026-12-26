use super::*;
use iroh_relay::server::{RelayConfig as HostRelay, RelayUrls, Server, ServerConfig};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

async fn endpoint(url: &RelayUrl, target: Option<u16>) -> Bridge {
    let ep = Endpoint::builder(presets::Minimal)
        .transport_config(transport_config())
        .clear_ip_transports()
        .alpns(vec![ALPN.to_vec()])
        .relay_mode(RelayMode::Custom(RelayMap::from(RelayConfig::new(
            url.clone(),
            None,
        ))))
        .bind()
        .await
        .unwrap();
    ep.online().await;
    Bridge::new(
        Config {
            id: ep.id(),
            relay: url.clone(),
            quic_port: None,
            target,
        },
        ep,
    )
}

#[tokio::test]
async fn relay_forwards_multiple_streams_only_while_authorized() {
    timeout(Duration::from_secs(20), async {
        let listener = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let mut relay = HostRelay::from_http_listener(listener).unwrap();
        let url: RelayUrl = format!("http://{}", relay.http_bind_addr).parse().unwrap();
        relay.relay_urls = Some(RelayUrls::new([url.clone()]).unwrap());
        relay.min_protocol_version = iroh_relay::http::ProtocolVersion::V3;
        let mut config = ServerConfig::default();
        config.relay = Some(relay);
        let server = Server::spawn(config).await.unwrap();
        let target = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let mut host = endpoint(&url, Some(target.local_addr().unwrap().port())).await;
        let mut client = endpoint(&url, None).await;
        let peer = host.endpoint.id();
        host.sync([client.endpoint.id()].into(), BTreeSet::new())
            .await;
        let ports = client.sync(BTreeSet::new(), [peer].into()).await;
        let port = ports[&peer.to_string()];
        let mut sockets = Vec::new();
        for message in [b"first", b"later"] {
            let mut tcp = TcpStream::connect((Ipv4Addr::LOCALHOST, port))
                .await
                .unwrap();
            tcp.write_all(message).await.unwrap();
            let (mut from_peer, _) = target.accept().await.unwrap();
            let mut buf = [0; 5];
            from_peer.read_exact(&mut buf).await.unwrap();
            assert_eq!(&buf, message);
            from_peer.write_all(b"reply").await.unwrap();
            tcp.read_exact(&mut buf).await.unwrap();
            assert_eq!(&buf, b"reply");
            sockets.push((tcp, from_peer));
        }
        assert_eq!(client.paths()[&peer.to_string()]["kind"], "relay");
        assert_eq!(client.sync(BTreeSet::new(), [peer].into()).await, ports);
        host.sync(BTreeSet::new(), BTreeSet::new()).await;
        for (mut tcp, _) in sockets {
            assert!(!matches!(tcp.read(&mut [0]).await, Ok(1)));
        }
        assert!(
            client
                .sync(BTreeSet::new(), BTreeSet::new())
                .await
                .is_empty()
        );
        assert!(client.paths().is_empty());
        server.shutdown().await.unwrap();
    })
    .await
    .expect("bridge test timed out");
}
