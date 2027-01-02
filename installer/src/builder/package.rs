//! SBU v2. Authenticate a bounded header, then verify every section before
//! parsing the firmware. No archive paths are extracted to the host.
use super::image;
use crate::disk;
use anyhow::{ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use openssl::{
    pkey::{Id, PKey},
    sign::Verifier,
};
use serde_json::Value;
use std::{
    collections::BTreeMap,
    fs,
    io::{BufRead, BufReader, Read},
    path::{Path, PathBuf},
};

const KEY: &[u8] = include_bytes!("../../../linux/update-key.pub");
const LIMITS: [usize; 6] = [1, 64, 16, 32, 80, 48];

pub struct Firmware {
    pub public: Vec<u8>,
    pub files: image::Files,
    pub pins: Vec<u8>,
}

#[derive(Clone, PartialEq, Eq)]
pub struct Selection {
    pub path: PathBuf,
    pub tag: String,
    signature: Vec<u8>,
}

fn header(reader: &mut impl BufRead, key: &[u8]) -> Result<(Value, Vec<u8>)> {
    let mut line = Vec::new();
    reader.take(1959).read_until(b'\n', &mut line)?;
    ensure!(line.pop() == Some(b'\n') && line.is_ascii());
    let mut encoded = [0; 89];
    reader.read_exact(&mut encoded)?;
    ensure!(encoded[88] == b'\n');
    let signature = STANDARD.decode(&encoded[..88])?;
    let key = PKey::public_key_from_pem(key)?;
    ensure!(
        key.id() == Id::ED25519
            && Verifier::new_without_digest(&key)?.verify_oneshot(&signature, &line)?
    );
    let meta: Value = serde_json::from_slice(&line)?;
    let number = r"(?:0|[1-9][0-9]{0,7})";
    let core = format!(r"{number}\.{number}\.{number}");
    let dependency = regex::Regex::new(&format!("^{core}$"))?;
    let firmware = regex::Regex::new(&format!(r"^v({core})(?:-(?:beta|rc)\.[1-9][0-9]{{0,7}})?$"))?;
    ensure!(
        meta.as_object().is_some_and(|o| o.len() == 9)
            && meta["format"] == "soliobridge-sbu-2"
            && meta["board"] == "Bridge-MT V1.1"
            && meta["sdk"] == 197
            && meta["kernel"] == "6.1.111-rt42"
            && meta["appApi"] == 2
            && ["z2m", "herdsman"].iter().all(|field| {
                meta[*field]
                    .as_str()
                    .is_some_and(|s| dependency.is_match(s))
            })
            && meta["tag"]
                .as_str()
                .and_then(|tag| firmware.captures(tag))
                .is_some_and(|parts| &parts[1] != "0.0.0")
            && meta["sections"].as_array().is_some_and(|a| a.len() == 6)
            && meta["sections"][1][1]
                .as_str()
                .is_some_and(disk::reviewed_root)
    );
    Ok((meta, signature))
}

fn decode(mut reader: impl BufRead, key: &[u8]) -> Result<(Firmware, String, Vec<u8>)> {
    let (meta, signature) = header(&mut reader, key)?;
    let mut section = |idx: usize| -> Result<Vec<u8>> {
        let pair = &meta["sections"][idx];
        ensure!(pair.as_array().is_some_and(|a| a.len() == 2));
        let n = usize::try_from(pair[0].as_u64().context("Missing length")?)?;
        ensure!((1..=LIMITS[idx] * 1024 * 1024).contains(&n));
        let mut bytes = vec![0; n];
        reader.read_exact(&mut bytes)?;
        ensure!(pair[1] == disk::digest(&bytes));
        Ok(bytes)
    };
    let app = section(0)?;
    let public = section(1)?;
    let archive = section(2)?;
    let system = section(3)?;
    section(4)?;
    section(5)?;
    ensure!(reader.fill_buf()?.is_empty());
    let mut inputs = BTreeMap::new();
    for (name, src) in serde_json::from_slice::<BTreeMap<String, String>>(&app)? {
        inputs.insert(name, src.into_bytes());
    }
    for (name, data) in serde_json::from_slice::<BTreeMap<String, String>>(&system)? {
        ensure!(inputs.insert(name, STANDARD.decode(data)?).is_none());
    }
    let tag = meta["tag"].as_str().context("Missing version")?.to_owned();
    ensure!(inputs.get("update-key.pub").is_some_and(|pin| pin == key));
    let policy = std::str::from_utf8(inputs.get("updates.cjs").context("Missing policy")?)?;
    ensure!(policy
        .lines()
        .any(|line| line.trim() == format!("version: \"{tag}\",")));
    let pins = inputs
        .remove("radio-pack.json")
        .context("Missing radio pins")?;
    let radio: Value = serde_json::from_slice(&pins)?;
    ensure!(radio["common"].is_object() && radio["variants"].is_array());
    image::check(&public)?;
    let files = image::components(&archive, inputs)?;
    Ok((
        Firmware {
            public,
            files,
            pins,
        },
        tag,
        signature,
    ))
}

impl Selection {
    pub fn select(path: PathBuf) -> Result<Self> {
        ensure!(path
            .extension()
            .is_some_and(|x| x.eq_ignore_ascii_case("sbu")));
        let (_, tag, signature) = decode(BufReader::new(disk::regular(&path)?), KEY)?;
        Ok(Self {
            path,
            tag,
            signature,
        })
    }
    pub fn load(&self) -> Result<Firmware> {
        let (firmware, tag, signature) = decode(BufReader::new(disk::regular(&self.path)?), KEY)?;
        ensure!(tag == self.tag && signature == self.signature);
        Ok(firmware)
    }
    #[cfg(test)]
    pub fn example() -> Self {
        Self {
            path: "SolioBridge-v1.2.3.sbu".into(),
            tag: "v1.2.3".into(),
            signature: vec![],
        }
    }
}

fn single(directory: &Path) -> Option<Selection> {
    let mut valid = fs::read_dir(directory)
        .ok()?
        .filter_map(|entry| Selection::select(entry.ok()?.path()).ok());
    let selected = valid.next()?;
    valid.next().is_none().then_some(selected)
}

pub fn adjacent() -> Option<Selection> {
    let exe = std::env::current_exe().ok()?;
    let mut folder = exe.parent()?;
    if cfg!(target_os = "macos") && folder.ends_with("Contents/MacOS") {
        folder = folder.ancestors().nth(3)?;
    }
    single(folder)
}

#[cfg(test)]
pub(super) fn fixture() -> Result<Firmware> {
    let mut inputs: BTreeMap<_, _> = image::paths()?
        .into_keys()
        .map(|name| (name, b"fixture\n".to_vec()))
        .collect();
    inputs.insert(
        "soliobridge.png".into(),
        include_bytes!("../../../docs/assets/icon.png").to_vec(),
    );
    Ok(Firmware {
        public: include_bytes!("../../../firmware/root.squashfs").to_vec(),
        pins: include_bytes!("../../../linux/radio-pack.json").to_vec(),
        files: image::components(include_bytes!("../../assets/public.tar.gz"), inputs)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use openssl::{pkey::Private, sign::Signer};

    fn metadata(tag: &str, sections: [(usize, String); 6]) -> Value {
        serde_json::json!({
            "format": "soliobridge-sbu-2", "board": "Bridge-MT V1.1",
            "sdk": 197, "kernel": "6.1.111-rt42", "appApi": 2,
            "z2m": "2.15.0", "herdsman": "11.4.3", "tag": tag, "sections": sections,
        })
    }

    fn signed_header(meta: &Value, key: &PKey<Private>) -> Result<Vec<u8>> {
        let line = meta.to_string();
        let sig = Signer::new_without_digest(key)?.sign_oneshot_to_vec(line.as_bytes())?;
        Ok(format!("{line}\n{}\n", STANDARD.encode(sig)).into_bytes())
    }

    #[test]
    fn firmware_accepts_numbered_prereleases_but_dependencies_stay_numeric() -> Result<()> {
        let key = PKey::generate_ed25519()?;
        let pin = key.public_key_to_pem()?;
        let mut meta = metadata("v1.2.3", std::array::from_fn(|_| (1, disk::PUBLIC.into())));
        let valid = |m: &Value| -> Result<bool> {
            Ok(header(&mut signed_header(m, &key)?.as_slice(), &pin).is_ok())
        };
        assert!(valid(&meta)?);
        meta["tag"] = "v1.2.2-beta.3".into();
        for pin in [disk::PUBLIC, disk::ORIGINAL_PUBLIC] {
            meta["sections"][1][1] = pin.into();
            assert!(valid(&meta)?);
        }
        // A valid signature alone cannot authorize an unknown RAM helper.
        meta["sections"][1][1] = disk::digest(b"unreviewed").into();
        assert!(!valid(&meta)?);
        meta["sections"][1][1] = disk::PUBLIC.into();
        for tag in ["v0.0.1", "v1.2.3-beta.1", "v12345678.0.0-rc.99999999"] {
            meta["tag"] = tag.into();
            assert!(valid(&meta)?, "{tag}");
        }
        for tag in [
            "v0.0.0",
            "v0.0.0-rc.1",
            "v01.2.3",
            "v1.2.03-beta.1",
            "v1.123456789.0",
            "1.2.3",
            "v1.2.3-alpha.1",
            "v1.2.3-rc",
            "v1.2.3-rc.0",
            "v1.2.3-beta.01",
            "v1.2.3-rc.123456789",
            "v1.2.3-RC.1",
            "v1.2.3-rc.1+build",
            "v1.2.3-beta.1\n",
            "v1.2.3-rc.1\u{0663}",
        ] {
            meta["tag"] = tag.into();
            assert!(!valid(&meta)?, "{tag}");
        }
        meta["tag"] = "v1.2.3-rc.1".into();
        for field in ["z2m", "herdsman"] {
            let mut changed = meta.clone();
            changed[field] = "2.15.0-rc.1".into();
            assert!(!valid(&changed)?, "{field}");
        }
        Ok(())
    }

    #[test]
    #[ignore = "requires a fresh fixture from ci/test-package.cjs"]
    fn node_signed_package() -> Result<()> {
        let folder =
            PathBuf::from(std::env::var_os("SOLIO_TEST_PACKAGE").context("Missing fixture")?);
        let pin = fs::read(folder.join("update-key.pub"))?;
        let bytes = fs::read(folder.join("test.sbu"))?;
        assert!(decode(bytes.as_slice(), KEY).is_err());
        let (firmware, tag, _) = decode(bytes.as_slice(), &pin)?;
        assert_eq!(tag, fs::read_to_string(folder.join("version"))?);
        assert_eq!(firmware.files["opt/update-key.pub"].1, pin);
        assert_eq!(
            firmware.files["opt/matter.mjs"],
            (
                0o644,
                fs::read(folder.join("dev/work/linux/matter/matter.mjs"))?
            )
        );
        assert_eq!(
            firmware.files["opt/index.html"].1,
            include_bytes!("../../../linux/index.html")
        );
        Ok(())
    }

    #[test]
    fn rejects_unsigned_or_wrong_extension() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("bad.sbu");
        fs::write(&path, b"{}\n")?;
        assert!(Selection::select(path).is_err());
        assert!(single(dir.path()).is_none());
        Ok(())
    }

    #[test]
    fn signed_package_verifies_all_six_sections() -> Result<()> {
        let key = PKey::generate_ed25519()?;
        let pin = key.public_key_to_pem()?;
        let mut system: BTreeMap<String, String> = image::paths()?
            .into_keys()
            .map(|name| (name, STANDARD.encode(b"test")))
            .collect();
        system.remove("index.html");
        system.insert(
            "updates.cjs".into(),
            STANDARD.encode(b"version: \"v1.4.0-rc.1\","),
        );
        system.insert("update-key.pub".into(), STANDARD.encode(&pin));
        system.insert(
            "radio-pack.json".into(),
            STANDARD.encode(include_bytes!("../../../linux/radio-pack.json")),
        );
        let system = serde_json::to_vec(&system)?;
        let parts: [&[u8]; 6] = [
            br#"{"index.html":"test"}"#,
            include_bytes!("../../../firmware/root.squashfs"),
            include_bytes!("../../assets/public.tar.gz"),
            &system,
            b"runtime",
            b"modules",
        ];
        let mut meta = metadata("v1.4.0-rc.1", parts.map(|b| (b.len(), disk::digest(b))));
        let mut bytes = signed_header(&meta, &key)?;
        let start = bytes.len();
        for part in parts {
            bytes.extend_from_slice(part);
        }
        assert_eq!(decode(bytes.as_slice(), &pin)?.1, "v1.4.0-rc.1");
        assert!(decode(bytes.as_slice(), KEY).is_err());
        // Changing the RC number breaks the signature. Even if re-signed,
        // the header must still match the firmware's embedded policy.
        meta["tag"] = "v1.4.0-rc.2".into();
        let mut alternate = signed_header(&meta, &key)?;
        assert!(decode(alternate.as_slice().chain(&bytes[start..]), &pin).is_err());
        alternate[start - 89..].copy_from_slice(&bytes[start - 89..start]);
        assert!(header(&mut alternate.as_slice(), &pin).is_err());
        let mut offset = start;
        for part in parts {
            bytes[offset] ^= 1;
            assert!(decode(bytes.as_slice(), &pin).is_err());
            bytes[offset] ^= 1;
            offset += part.len();
        }
        bytes.push(0);
        assert!(decode(bytes.as_slice(), &pin).is_err());
        Ok(())
    }
}
