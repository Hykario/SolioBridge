//! Bind a fresh HTTPS identity to the two factory addresses of this capture.
use crate::{board, bundle, disk, web};
use anyhow::{ensure, Context, Result};
use openssl::{
    asn1::Asn1Time,
    bn::{BigNum, MsbOption},
    ec::{EcGroup, EcKey},
    hash::MessageDigest,
    nid::Nid,
    pkey::{PKey, Private},
    x509::{
        extension::{
            AuthorityKeyIdentifier, BasicConstraints, ExtendedKeyUsage, SubjectAlternativeName,
            SubjectKeyIdentifier,
        },
        X509NameBuilder, X509,
    },
};
use std::{fs, net::Ipv4Addr, path::Path};
use time::OffsetDateTime;

fn server_identity(ip: Ipv4Addr) -> Result<(X509, PKey<Private>)> {
    let group = EcGroup::from_curve_name(Nid::X9_62_PRIME256V1)?;
    let key = PKey::from_ec_key(EcKey::generate(&group)?)?;
    let mut name = X509NameBuilder::new()?;
    name.append_entry_by_nid(Nid::COMMONNAME, "SolioBridge")?;
    let name = name.build();
    let mut serial = BigNum::new()?;
    serial.rand(159, MsbOption::ONE, false)?;
    let serial = serial.to_asn1_integer()?;
    let now = OffsetDateTime::now_utc().unix_timestamp();
    let start = Asn1Time::from_unix(now)?;
    let end = Asn1Time::from_unix(now + 365 * 86_400)?;

    let mut cert = X509::builder()?;
    cert.set_version(2)?;
    cert.set_serial_number(&serial)?;
    cert.set_subject_name(&name)?;
    cert.set_issuer_name(&name)?;
    cert.set_pubkey(&key)?;
    cert.set_not_before(&start)?;
    cert.set_not_after(&end)?;
    let subject = SubjectKeyIdentifier::new().build(&cert.x509v3_context(None, None))?;
    cert.append_extension(subject)?;
    let issuer = AuthorityKeyIdentifier::new()
        .keyid(true)
        .build(&cert.x509v3_context(None, None))?;
    cert.append_extension(issuer)?;
    let names = SubjectAlternativeName::new()
        .ip(&ip.to_string())
        .ip("192.168.4.1")
        .dns("bridge-mt-test")
        .dns("bridge-mt-test.local")
        .build(&cert.x509v3_context(None, None))?;
    cert.append_extension(names)?;
    cert.append_extension(BasicConstraints::new().critical().build()?)?;
    cert.append_extension(ExtendedKeyUsage::new().server_auth().build()?)?;
    cert.sign(&key, MessageDigest::sha256())?;
    Ok((cert.build(), key))
}

pub(super) fn provision(
    stock: &Path,
    access: &Path,
    ip: Ipv4Addr,
    stock_digest: &str,
) -> Result<()> {
    ensure!(ip.is_private(), "Expected a private Ethernet lease.");
    ensure!(
        stock_digest.len() == 64
            && stock_digest
                .bytes()
                .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f')),
        "Invalid stock identity."
    );
    disk::check_manifest(stock, stock_digest)?;
    let data: serde_json::Value =
        serde_json::from_str(&disk::manifest(&stock.join("factory-macs.json"))?)?;
    let wired = data["eth0"].as_str().context("Missing Ethernet address.")?;
    let wifi = data["wlan0"].as_str().context("Missing Wi-Fi address.")?;
    ensure!(
        data["stock"] == stock_digest
            && wired != wifi
            && board::valid_mac(wired)
            && board::valid_mac(wifi),
        "Invalid factory addresses or mismatched stock backup."
    );

    let (cert, key) = server_identity(ip)?;
    // Inherit the private staging folder's ACL on Windows. Never reuse an identity.
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        fs::DirBuilder::new().mode(0o700).create(access)?;
    }
    #[cfg(not(unix))]
    fs::create_dir(access)?;
    bundle::create(&access.join("eth0"), format!("{wired}\n").as_bytes())?;
    bundle::create(&access.join("wlan0"), format!("{wifi}\n").as_bytes())?;
    bundle::create(&access.join("key.pem"), &key.private_key_to_pem_pkcs8()?)?;
    bundle::create(&access.join("cert.pem"), &cert.to_pem()?)?;
    let pin = web::fingerprint(access)?;
    bundle::create(
        &access.join("fingerprint.txt"),
        format!("Certificate SHA-256\n{pin}\n").as_bytes(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use openssl::x509::X509ExtendedKeyUsage;

    const IP: Ipv4Addr = Ipv4Addr::new(192, 168, 10, 44);
    const WIRED: &str = "00:00:5e:00:53:ae";
    const WIFI: &str = "00:00:5e:00:53:bf";

    fn fixture(stock: &Path, digest: &str, wifi: &str) -> Result<()> {
        fs::write(
            stock.join("SHA256SUMS"),
            format!("{digest}  first.img\n{digest}  second.img\n"),
        )?;
        let record = serde_json::json!({"stock":digest,"eth0":WIRED,"wlan0":wifi});
        fs::write(stock.join("factory-macs.json"), record.to_string())?;
        Ok(())
    }

    #[test]
    fn fresh_private_identity_has_the_expected_server_profile() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let stock = tmp.path();
        let access = stock.join("access");
        let digest = disk::digest(b"synthetic stock");
        fixture(stock, &digest, WIFI)?;
        provision(stock, &access, IP, &digest)?;
        assert_eq!(fs::read_dir(&access)?.count(), 5);
        assert_eq!(
            fs::read_to_string(access.join("eth0"))?,
            format!("{WIRED}\n")
        );
        assert_eq!(
            fs::read_to_string(access.join("wlan0"))?,
            format!("{WIFI}\n")
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(access.metadata()?.permissions().mode() & 0o777, 0o700);
            for entry in fs::read_dir(&access)? {
                assert_eq!(entry?.metadata()?.permissions().mode() & 0o777, 0o600);
            }
        }

        let key = PKey::private_key_from_pem(&fs::read(access.join("key.pem"))?)?;
        let cert = X509::from_pem(&fs::read(access.join("cert.pem"))?)?;
        let public = cert.public_key()?;
        assert!(key.public_eq(&public) && cert.verify(&public)?);
        assert_eq!(
            key.ec_key()?.group().curve_name(),
            Some(Nid::X9_62_PRIME256V1)
        );
        assert_eq!(
            cert.signature_algorithm().object().nid(),
            Nid::ECDSA_WITH_SHA256
        );
        assert_eq!(cert.subject_name().to_der()?, cert.issuer_name().to_der()?);
        let cn = cert
            .subject_name()
            .entries_by_nid(Nid::COMMONNAME)
            .next()
            .unwrap();
        assert_eq!(cn.data().as_slice(), b"SolioBridge");
        let duration = cert.not_before().diff(cert.not_after())?;
        assert_eq!((duration.days, duration.secs), (365, 0));
        assert_eq!(
            cert.extended_key_usage(),
            Some(X509ExtendedKeyUsage::SSL_SERVER)
        );
        let text = String::from_utf8(cert.to_text()?)?;
        assert!(text.contains("Basic Constraints: critical") && text.contains("CA:FALSE"));
        let names = cert.subject_alt_names().unwrap();
        assert_eq!(names.len(), 4);
        assert_eq!(names[0].ipaddress().unwrap(), IP.octets());
        assert_eq!(names[1].ipaddress().unwrap(), [192, 168, 4, 1]);
        assert_eq!(names[2].dnsname(), Some("bridge-mt-test"));
        assert_eq!(names[3].dnsname(), Some("bridge-mt-test.local"));
        let hash = cert.digest(MessageDigest::sha256())?;
        let pin = fs::read_to_string(access.join("fingerprint.txt"))?;
        assert_eq!(
            pin,
            format!("Certificate SHA-256\n{}\n", web::fingerprint(&access)?)
        );
        assert_eq!(
            pin.lines().nth(1).unwrap().replace(':', ""),
            hex::encode_upper(hash)
        );
        assert!(provision(stock, &access, IP, &digest).is_err());
        assert_eq!(fs::read(access.join("cert.pem"))?, cert.to_pem()?);
        let other = stock.join("other");
        provision(stock, &other, IP, &digest)?;
        assert_ne!(web::fingerprint(&access)?, web::fingerprint(&other)?);
        Ok(())
    }

    #[test]
    fn invalid_identity_never_partially_provisions() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let stock = tmp.path();
        let access = stock.join("access");
        let digest = disk::digest(b"synthetic stock");
        for wifi in [
            WIRED,
            "00:00:00:00:00:00",
            "01:00:5e:00:53:01",
            "02:00:5e:00:53:01",
            "bad",
        ] {
            fixture(stock, &digest, wifi)?;
            assert!(provision(stock, &access, IP, &digest).is_err());
        }
        fixture(stock, "bad", WIFI)?;
        assert!(provision(stock, &access, IP, "bad").is_err());
        fixture(stock, &digest, WIFI)?;
        for ip in [
            Ipv4Addr::LOCALHOST,
            Ipv4Addr::UNSPECIFIED,
            Ipv4Addr::new(8, 8, 8, 8),
        ] {
            assert!(provision(stock, &access, ip, &digest).is_err());
        }
        let other = disk::digest(b"another board");
        assert!(provision(stock, &access, IP, &other).is_err());
        fs::write(
            stock.join("factory-macs.json"),
            serde_json::json!({"stock":other,"eth0":WIRED,"wlan0":WIFI}).to_string(),
        )?;
        assert!(provision(stock, &access, IP, &digest).is_err());
        assert!(!access.exists());
        Ok(())
    }
}
