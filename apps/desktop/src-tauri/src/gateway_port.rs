use std::net::{Ipv4Addr, TcpListener};

pub(super) fn pick_gateway_port() -> Result<u16, String> {
    choose_port(|port| {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, port)).ok()?;
        Some(listener.local_addr().ok()?.port())
    })
    .ok_or_else(|| "无法为学习服务分配大于 15000 的本机端口，请检查本机端口限制后重启。".into())
}

fn choose_port(mut try_bind: impl FnMut(u16) -> Option<u16>) -> Option<u16> {
    // Windows 的动态端口范围可能全部在 15000 以下，重复绑定 0 无法越过上限。
    // 优先采用系统分配的端口，否则在动态/私有端口段显式试绑，避开占用和保留段。
    std::iter::once(0)
        .chain((0..32).map(|_| fastrand::u16(49_152..=u16::MAX)))
        .find_map(|port| try_bind(port).filter(|&bound| bound > 15_000))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_system_port_without_probing_others() {
        assert_eq!(
            choose_port(|port| {
                assert_eq!(port, 0);
                Some(15_001)
            }),
            Some(15_001)
        );
    }

    #[test]
    fn low_dynamic_range_retries_busy_high_ports() {
        let mut probes = 0;
        let selected = choose_port(|port| {
            if port == 0 {
                return Some(15_000);
            }
            assert!(port >= 49_152);
            probes += 1;
            (probes == 3).then_some(port)
        });
        assert!(selected.unwrap() >= 49_152);
        assert_eq!(probes, 3);
    }

    #[test]
    fn unavailable_ports_stop_after_bounded_attempts() {
        let mut attempts = 0;
        let selected = choose_port(|_| {
            attempts += 1;
            None
        });
        assert_eq!(selected, None);
        assert_eq!(attempts, 33);
    }

    #[test]
    fn real_loopback_port_meets_desktop_contract() {
        assert!(pick_gateway_port().unwrap() > 15_000);
    }
}
