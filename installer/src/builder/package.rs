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
    let pattern = regex::Regex::new(r"^v(?:0|[1-9]\d{0,7})(?:\.(?:0|[1-9]\d{0,7})){2}$")?;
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
                    .is_some_and(|s| pattern.is_match(&format!("v{s}")))
            })
            && meta["tag"]
                .as_str()
                .is_some_and(|tag| pattern.is_match(tag) && tag != "v0.0.0")
            && meta["sections"].as_array().is_some_and(|a| a.len() == 6)
            && meta["sections"][1][1] == disk::PUBLIC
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
        use openssl::sign::Signer;
        let key = PKey::generate_ed25519()?;
        let pin = key.public_key_to_pem()?;
        let mut system: BTreeMap<String, String> = image::paths()?
            .into_keys()
            .map(|name| (name, STANDARD.encode(b"test")))
            .collect();
        system.remove("index.html");
        system.insert(
            "updates.cjs".into(),
            STANDARD.encode(b"version: \"v1.4.0\","),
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
        let meta=serde_json::json!({"format":"soliobridge-sbu-2","board":"Bridge-MT V1.1","sdk":197,"kernel":"6.1.111-rt42","appApi":2,"z2m":"2.14.4","herdsman":"11.3.0","tag":"v1.4.0","sections":parts.map(|b|(b.len(),disk::digest(b)))}).to_string();
        let sig = Signer::new_without_digest(&key)?.sign_oneshot_to_vec(meta.as_bytes())?;
        let mut bytes = format!("{meta}\n{}\n", STANDARD.encode(sig)).into_bytes();
        let start = bytes.len();
        for part in parts {
            bytes.extend_from_slice(part);
        }
        assert_eq!(decode(bytes.as_slice(), &pin)?.1, "v1.4.0");
        assert!(decode(bytes.as_slice(), KEY).is_err());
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
