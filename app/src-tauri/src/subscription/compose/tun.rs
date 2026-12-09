use super::super::bypass::BypassPlan;
use super::super::models::CustomConfig;

/// Windows NIC drivers commonly break on jumbo MTU through wintun; elsewhere 9000 cuts syscalls.
pub const fn default_mtu(windows: bool) -> u16 {
    if windows {
        1500
    } else {
        9000
    }
}

pub(super) fn effective_mtu(cfg: &CustomConfig) -> u16 {
    if cfg.tun_mtu == 0 {
        default_mtu(cfg!(windows))
    } else {
        cfg.tun_mtu
    }
}

pub(super) fn write_tun(out: &mut String, cfg: &CustomConfig, plan: &BypassPlan) {
    if !cfg.tun_enable {
        return;
    }
    out.push_str("\ntun:\n");
    out.push_str("  enable: true\n");
    out.push_str(&format!("  stack: {}\n", cfg.tun_stack));
    out.push_str(&format!("  mtu: {}\n", effective_mtu(cfg)));
    out.push_str("  auto-route: true\n");
    out.push_str("  auto-detect-interface: true\n");
    // strict-route blocks leaks around the tunnel; LAN reachability comes from route-exclude-address.
    out.push_str(&format!("  strict-route: {}\n", cfg.tun_strict_route));
    out.push_str("  dns-hijack:\n");
    out.push_str("    - any:53\n");
    out.push_str("    - tcp://any:53\n");
    if !plan.route_exclude.is_empty() {
        out.push_str("  route-exclude-address:\n");
        for cidr in &plan.route_exclude {
            out.push_str(&format!("    - {cidr}\n"));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_mtu_strict_route_and_route_excludes() {
        let plan = BypassPlan { route_exclude: vec!["10.0.0.0/8".into()], ..BypassPlan::default() };
        let mut out = String::new();
        write_tun(&mut out, &CustomConfig { tun_mtu: 1400, ..CustomConfig::default() }, &plan);
        assert!(out.contains("  stack: mixed\n  mtu: 1400\n"));
        assert!(out.contains("  strict-route: true\n"));
        assert!(out.ends_with("  route-exclude-address:\n    - 10.0.0.0/8\n"));

        let mut auto = String::new();
        write_tun(&mut auto, &CustomConfig { tun_strict_route: false, ..CustomConfig::default() }, &BypassPlan::default());
        assert!(auto.contains(&format!("  mtu: {}\n", default_mtu(cfg!(windows)))));
        assert!(auto.contains("  strict-route: false\n") && !auto.contains("route-exclude"));

        let mut off = String::new();
        write_tun(&mut off, &CustomConfig { tun_enable: false, ..CustomConfig::default() }, &plan);
        assert!(off.is_empty());
        assert_eq!((default_mtu(true), default_mtu(false)), (1500, 9000));
    }
}
