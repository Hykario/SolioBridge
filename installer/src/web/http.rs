//! One direct connection per request. No proxies, automatic redirects or
//! replays of form submissions. Only the two public probes use plain HTTP.
use super::{Check, Error, INVALID, UNAVAILABLE};
use openssl::{
    ssl::{SslConnector, SslMethod, SslVersion},
    x509::{store::X509StoreBuilder, X509},
};
use serde_json::Value;
use std::{
    fs,
    io::{Read, Write},
    net::{Ipv4Addr, SocketAddr, TcpStream},
    path::Path,
    time::Duration,
};

const CERT_ERROR: Error =
    Error("Could not verify the bridge certificate. Check the release and the PC clock.");
const MAX_BODY: usize = 1024 * 1024;
const MAX_WIRE: usize = MAX_BODY + 64 * 1024;

pub(super) fn certificate(access: &Path) -> Check<Vec<u8>> {
    let pem = fs::read(access.join("cert.pem")).map_err(|_| CERT_ERROR)?;
    X509::from_pem(&pem)
        .and_then(|cert| cert.to_der())
        .map_err(|_| CERT_ERROR)
}

pub(super) struct Request<'a> {
    pub port: u16,
    pub path: &'static str,
    pub cookie: &'a str,
    pub post: Option<(&'static str, &'a str)>,
}

impl<'a> Request<'a> {
    pub fn form(path: &'static str, cookie: &'a str, body: &'a str) -> Self {
        Self {
            port: 443,
            path,
            cookie,
            post: Some(("application/x-www-form-urlencoded", body)),
        }
    }

    pub fn json(path: &'static str, cookie: &'a str, body: &'a str) -> Self {
        Self {
            port: 443,
            path,
            cookie,
            post: Some(("application/json", body)),
        }
    }

    fn encode(&self, ip: Ipv4Addr) -> Check<String> {
        let host = match self.port {
            443 => ip.to_string(),
            8080 => format!("{ip}:8080"),
            80 | 8082 if self.cookie.is_empty() && self.post.is_none() => {
                format!("{ip}:{}", self.port)
            }
            _ => return Err(INVALID),
        };
        let method = if self.post.is_some() { "POST" } else { "GET" };
        let mut wire = format!("{method} {} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\nCache-Control: no-cache\r\n", self.path);
        if !self.cookie.is_empty() {
            wire.push_str(&format!("Cookie: {}\r\n", self.cookie));
        }
        if let Some((kind, body)) = self.post {
            wire.push_str(&format!("Origin: https://{host}\r\nContent-Type: {kind}\r\nContent-Length: {}\r\n\r\n{body}", body.len()));
        } else {
            wire.push_str("\r\n");
        }
        Ok(wire)
    }
}

pub(super) struct Reply {
    pub status: u16,
    pub body: String,
    pub cookies: Vec<String>,
    pub location: Option<String>,
}

impl Reply {
    pub fn json(&self) -> Check<Value> {
        serde_json::from_str(&self.body).map_err(|_| INVALID)
    }

    pub fn cookie(&self, prefix: &str) -> Option<String> {
        self.cookies.iter().find_map(|s| {
            let value = s.split(';').next()?;
            let hex = value.strip_prefix(prefix)?;
            (hex.len() == 64
                && hex
                    .bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)))
            .then(|| value.to_owned())
        })
    }
}

pub(super) trait Client {
    fn send(&self, req: Request<'_>) -> Check<Reply>;

    fn request(&self, req: Request<'_>, expected: u16) -> Check<Reply> {
        let reply = self.send(req)?;
        match reply.status {
            503 => Err(UNAVAILABLE),
            status if status == expected => Ok(reply),
            _ => Err(Error(
                "The bridge returned an unexpected HTTP status. Check the boot state and network.",
            )),
        }
    }

    fn get(&self, port: u16, path: &'static str, expected: u16, cookie: &str) -> Check<Reply> {
        self.request(
            Request {
                port,
                path,
                cookie,
                post: None,
            },
            expected,
        )
    }
}

pub(super) struct Bridge {
    ip: Ipv4Addr,
    tls: Option<(SslConnector, Vec<u8>)>,
}

impl Bridge {
    pub fn plain(ip: Ipv4Addr) -> Self {
        Self { ip, tls: None }
    }

    pub fn pinned(ip: Ipv4Addr, access: &Path) -> Check<Self> {
        let pin = certificate(access)?;
        let mut store = X509StoreBuilder::new().map_err(|_| CERT_ERROR)?;
        store
            .add_cert(X509::from_der(&pin).map_err(|_| CERT_ERROR)?)
            .map_err(|_| CERT_ERROR)?;
        let mut builder = SslConnector::builder(SslMethod::tls_client()).map_err(|_| CERT_ERROR)?;
        builder.set_cert_store(store.build());
        builder
            .set_min_proto_version(Some(SslVersion::TLS1_2))
            .map_err(|_| CERT_ERROR)?;
        Ok(Self {
            ip,
            tls: Some((builder.build(), pin)),
        })
    }

    fn exchange(&self, tcp: TcpStream, req: &Request<'_>) -> Check<Reply> {
        let wire = req.encode(self.ip)?;
        if matches!(req.port, 80 | 8082) {
            return transact(tcp, &wire);
        }

        // DHCP can change the IP on a reboot. Identify the peer by the complete
        // release certificate before sending a single HTTP byte, on both ports.
        let (connector, pin) = self.tls.as_ref().ok_or(CERT_ERROR)?;
        let config = connector
            .configure()
            .map_err(|_| CERT_ERROR)?
            .verify_hostname(false);
        let stream = config
            .connect(&self.ip.to_string(), tcp)
            .map_err(|_| CERT_ERROR)?;
        let cert = stream.ssl().peer_certificate().ok_or(CERT_ERROR)?;
        if &cert.to_der().map_err(|_| CERT_ERROR)? != pin {
            return Err(CERT_ERROR);
        }
        transact(stream, &wire)
    }
}

impl Client for Bridge {
    fn send(&self, req: Request<'_>) -> Check<Reply> {
        let address = SocketAddr::from((self.ip, req.port));
        let timeout = Duration::from_secs(if matches!(req.port, 80 | 8082) { 5 } else { 15 });
        let tcp = TcpStream::connect_timeout(&address, timeout).map_err(|_| UNAVAILABLE)?;
        tcp.set_read_timeout(Some(timeout))
            .map_err(|_| UNAVAILABLE)?;
        tcp.set_write_timeout(Some(timeout))
            .map_err(|_| UNAVAILABLE)?;
        let reply = self.exchange(tcp, &req)?;
        if req.port == 80 && reply.location != Some(format!("https://{}/", self.ip)) {
            return Err(Error(
                "The bridge did not redirect to its own HTTPS dashboard.",
            ));
        }
        Ok(reply)
    }
}

fn transact(mut stream: impl Read + Write, wire: &str) -> Check<Reply> {
    stream.write_all(wire.as_bytes()).map_err(|_| UNAVAILABLE)?;
    let mut raw = Vec::new();
    stream
        .take(MAX_WIRE as u64 + 1)
        .read_to_end(&mut raw)
        .map_err(|_| UNAVAILABLE)?;
    if raw.len() > MAX_WIRE {
        return Err(INVALID);
    }
    parse(&raw)
}

fn parse(raw: &[u8]) -> Check<Reply> {
    let mut headers = [httparse::EMPTY_HEADER; 48];
    let mut parsed = httparse::Response::new(&mut headers);
    let httparse::Status::Complete(n) = parsed.parse(raw).map_err(|_| INVALID)? else {
        return Err(UNAVAILABLE);
    };
    let mut reply = Reply {
        status: parsed.code.ok_or(INVALID)?,
        body: String::new(),
        cookies: Vec::new(),
        location: None,
    };
    let mut len = None;
    let mut chunked = false;
    for header in parsed.headers.iter() {
        let value = std::str::from_utf8(header.value).map_err(|_| INVALID)?;
        match header.name.to_ascii_lowercase().as_str() {
            "location" => reply.location = Some(value.to_owned()),
            "set-cookie" => reply.cookies.push(value.to_owned()),
            "content-length" if len.is_none() && !chunked => {
                len = Some(value.parse::<usize>().map_err(|_| INVALID)?);
            }
            "transfer-encoding"
                if len.is_none() && !chunked && value.eq_ignore_ascii_case("chunked") =>
            {
                chunked = true;
            }
            "content-length" | "transfer-encoding" => return Err(INVALID),
            _ => {}
        }
    }
    let payload = &raw[n..];
    let body = if chunked {
        unchunk(payload)?
    } else {
        if len.is_some_and(|size| size != payload.len()) || payload.len() > MAX_BODY {
            return Err(INVALID);
        }
        payload.to_vec()
    };
    reply.body = String::from_utf8(body).map_err(|_| INVALID)?;
    Ok(reply)
}

fn unchunk(mut buf: &[u8]) -> Check<Vec<u8>> {
    let mut output = Vec::new();
    loop {
        let httparse::Status::Complete((start, len)) =
            httparse::parse_chunk_size(buf).map_err(|_| INVALID)?
        else {
            return Err(INVALID);
        };
        if len > (MAX_BODY - output.len()) as u64 {
            return Err(INVALID);
        }
        let end = start + len as usize;
        if buf.get(end..end + 2) != Some(&b"\r\n"[..]) {
            return Err(INVALID);
        }
        output.extend_from_slice(&buf[start..end]);
        buf = &buf[end + 2..];
        if len == 0 {
            return if buf.is_empty() {
                Ok(output)
            } else {
                Err(INVALID)
            };
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use openssl::{
        asn1::{Asn1Integer, Asn1Time},
        bn::BigNum,
        ec::{EcGroup, EcKey},
        hash::MessageDigest,
        nid::Nid,
        pkey::{PKey, Private},
        ssl::SslAcceptor,
        x509::X509NameBuilder,
    };
    use std::{net::TcpListener, thread};

    fn identity() -> (X509, PKey<Private>) {
        let group = EcGroup::from_curve_name(Nid::X9_62_PRIME256V1).unwrap();
        let key = PKey::from_ec_key(EcKey::generate(&group).unwrap()).unwrap();
        let mut name = X509NameBuilder::new().unwrap();
        name.append_entry_by_text("CN", "test").unwrap();
        let name = name.build();
        let mut cert = X509::builder().unwrap();
        cert.set_version(2).unwrap();
        cert.set_serial_number(&Asn1Integer::from_bn(&BigNum::from_u32(1).unwrap()).unwrap())
            .unwrap();
        cert.set_pubkey(&key).unwrap();
        cert.set_subject_name(&name).unwrap();
        cert.set_issuer_name(&name).unwrap();
        cert.set_not_before(&Asn1Time::days_from_now(0).unwrap())
            .unwrap();
        cert.set_not_after(&Asn1Time::days_from_now(1).unwrap())
            .unwrap();
        cert.sign(&key, MessageDigest::sha256()).unwrap();
        (cert.build(), key)
    }

    #[test]
    fn exact_pin_precedes_cookie_and_works_on_both_ports() {
        let dir = tempfile::tempdir().unwrap();
        let (cert, key) = identity();
        fs::write(dir.path().join("cert.pem"), cert.to_pem().unwrap()).unwrap();
        let client = Bridge::pinned(Ipv4Addr::LOCALHOST, dir.path()).unwrap();
        let (other, other_key) = identity();
        for (port, trusted) in [(443, true), (8080, true), (8080, false)] {
            let mut builder = SslAcceptor::mozilla_intermediate(SslMethod::tls_server()).unwrap();
            builder
                .set_certificate(if trusted { &cert } else { &other })
                .unwrap();
            builder
                .set_private_key(if trusted { &key } else { &other_key })
                .unwrap();
            let server = builder.build();
            let socket = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
            let tcp = TcpStream::connect(socket.local_addr().unwrap()).unwrap();
            let timeout = Some(Duration::from_secs(5));
            tcp.set_read_timeout(timeout).unwrap();
            let worker = thread::spawn(move || {
                let (tcp, _) = socket.accept().unwrap();
                tcp.set_read_timeout(timeout).unwrap();
                let Ok(mut tls) = server.accept(tcp) else {
                    return false;
                };
                let mut buf = [0; 1024];
                let n = tls.read(&mut buf).unwrap_or_default();
                if n == 0 {
                    return false;
                }
                let request = std::str::from_utf8(&buf[..n]).unwrap();
                assert!(request.contains("Cookie: fixture=ok\r\n"));
                tls.write_all(
                    b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n2\r\nok\r\n0\r\n\r\n",
                )
                .unwrap();
                let _ = tls.shutdown();
                true
            });
            let response = client.exchange(
                tcp,
                &Request {
                    port,
                    path: "/",
                    cookie: "fixture=ok",
                    post: None,
                },
            );
            assert_eq!(worker.join().unwrap(), trusted);
            assert_eq!(
                response.map(|r| r.body),
                if trusted {
                    Ok("ok".to_owned())
                } else {
                    Err(CERT_ERROR)
                }
            );
        }
    }

    #[test]
    fn reject_credentials_on_cleartext_ports() {
        for port in [80, 8082] {
            let req = Request {
                port,
                path: "/",
                cookie: "never=send",
                post: None,
            };
            assert!(req.encode(Ipv4Addr::LOCALHOST).is_err());
        }
    }

    #[test]
    fn reject_malformed_responses_and_cookies() {
        for wire in [
            "HTTP/1.1 200 OK\r\nContent-Length: 4\r\n\r\nab",
            "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nContent-Length: 4\r\n\r\n",
            "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n2\r\nok\r\n",
            "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\nFFFFFFFFFFFFFFFF\r\n",
        ] {
            assert!(parse(wire.as_bytes()).is_err());
        }
        let raw = b"HTTP/1.1 303 See Other\r\nSet-cookie: __Host-bridge=bad; Secure\r\n\r\n";
        assert!(parse(raw).unwrap().cookie("__Host-bridge=").is_none());
    }
}
