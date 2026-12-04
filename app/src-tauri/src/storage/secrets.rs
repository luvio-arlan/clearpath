use super::*;

pub(super) fn secrets_cache() -> &'static Mutex<HashMap<String, NodeSecrets>> {
    SECRETS_CACHE.get_or_init(Mutex::default)
}

/// Caller holds the writer lock; readers see a snapshot only after its atomic rename succeeds.
pub(super) fn update_secrets(mutate: impl FnOnce(&mut HashMap<String, NodeSecrets>) -> bool) -> Result<(), String> {
    let _writer = lock_ignoring_poison(&SECRETS_WRITE_LOCK);
    let path = secrets_file();
    let mut snapshot = load_json_for_write(&path)?.unwrap_or_default();
    if mutate(&mut snapshot) {
        persist_cached(&path, secrets_cache(), snapshot)?;
    }
    Ok(())
}

pub fn load_secrets(node_id: &str) -> NodeSecrets {
    lock_ignoring_poison(secrets_cache())
        .get(node_id)
        .cloned()
        .unwrap_or_default()
}

pub(super) fn intel_keys_cache() -> &'static Mutex<IpIntelKeys> {
    INTEL_KEYS_CACHE.get_or_init(Mutex::default)
}

fn intel_keys_status(keys: &IpIntelKeys) -> IpIntelKeysStatus {
    IpIntelKeysStatus {
        abuseipdb_configured: keys
            .abuseipdb_key
            .as_deref()
            .and_then(|s| validate::intel_key(s, IntelProvider::AbuseIpDb).ok().flatten()).is_some(),
        ipqs_configured: keys
            .ipqs_key
            .as_deref()
            .and_then(|s| validate::intel_key(s, IntelProvider::Ipqs).ok().flatten()).is_some(),
    }
}

fn apply_key_patch(slot: &mut Option<String>, incoming: Option<String>, provider: IntelProvider) -> Result<(), String> {
    if let Some(raw) = incoming {
        *slot = validate::intel_key(&raw, provider)?.map(str::to_owned);
    }
    Ok(())
}

pub fn load_intel_keys() -> IpIntelKeys {
    lock_ignoring_poison(intel_keys_cache()).clone()
}

pub fn get_intel_keys_status() -> IpIntelKeysStatus {
    let keys = lock_ignoring_poison(intel_keys_cache());
    intel_keys_status(&keys)
}

pub fn update_intel_keys(patch: IpIntelKeysPatch) -> Result<IpIntelKeysStatus, String> {
    let _writer = lock_ignoring_poison(&INTEL_KEYS_WRITE_LOCK);
    ensure_dirs()?;
    let path = intel_keys_file();
    let mut snapshot = load_json_for_write::<IpIntelKeys>(&path)?.unwrap_or_default();
    apply_key_patch(&mut snapshot.abuseipdb_key, patch.abuseipdb_key, IntelProvider::AbuseIpDb)?;
    apply_key_patch(&mut snapshot.ipqs_key, patch.ipqs_key, IntelProvider::Ipqs)?;
    let status = intel_keys_status(&snapshot);
    persist_cached(&path, intel_keys_cache(), snapshot)?;
    Ok(status)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn intel_key_patch_sets_keeps_and_clears() {
        let mut keys = IpIntelKeys::default();
        apply_key_patch(&mut keys.abuseipdb_key, Some("  abc123  ".into()), IntelProvider::AbuseIpDb).unwrap();
        apply_key_patch(&mut keys.ipqs_key, None, IntelProvider::Ipqs).unwrap();
        assert_eq!(keys.abuseipdb_key.as_deref(), Some("abc123"));
        assert!(keys.ipqs_key.is_none());
        assert_eq!(
            intel_keys_status(&keys),
            IpIntelKeysStatus {
                abuseipdb_configured: true,
                ipqs_configured: false,
            }
        );

        assert!(apply_key_patch(&mut keys.abuseipdb_key, Some("bad\nkey".into()), IntelProvider::AbuseIpDb).is_err());
        apply_key_patch(&mut keys.abuseipdb_key, None, IntelProvider::AbuseIpDb).unwrap();
        assert_eq!(keys.abuseipdb_key.as_deref(), Some("abc123"));

        apply_key_patch(&mut keys.abuseipdb_key, Some("   ".into()), IntelProvider::AbuseIpDb).unwrap();
        assert!(keys.abuseipdb_key.is_none());
        assert!(!intel_keys_status(&keys).abuseipdb_configured);
    }
}
