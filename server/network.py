"""局域网 IP 探测、端口占用检测与接入信息构造。"""
from __future__ import annotations

import ipaddress
import socket
from typing import Any, Dict, List


def _is_rfc1918(ip_obj: ipaddress.IPv4Address) -> bool:
    return (
        ip_obj in ipaddress.IPv4Network("192.168.0.0/16")
        or ip_obj in ipaddress.IPv4Network("10.0.0.0/8")
        or ip_obj in ipaddress.IPv4Network("172.16.0.0/12")
    )


def _primary_route_ipv4() -> str:
    """探测默认出网路由对应的本机 IPv4（不实际发包）。"""
    for target in (("223.5.5.5", 53), ("8.8.8.8", 80), ("192.168.1.1", 80)):
        try:
            with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
                s.settimeout(0.3)
                s.connect(target)
                ip = s.getsockname()[0]
                if ip and not ip.startswith("127.") and not ip.startswith("169.254."):
                    return ip
        except OSError:
            continue
    return ""


def detect_lan_ipv4_addresses() -> List[str]:
    """枚举适合局域网设备访问的本机 IPv4 地址（排除回环、APIPA 与代理 TUN 网段）。"""
    candidates: List[str] = []
    primary = _primary_route_ipv4()
    if primary:
        candidates.append(primary)

    try:
        hostname = socket.gethostname()
        for info in socket.getaddrinfo(hostname, None, socket.AF_INET):
            ip = info[4][0]
            if ip not in candidates:
                candidates.append(ip)
    except OSError:
        pass

    rfc1918_ips: List[str] = []
    other_private_ips: List[str] = []
    tun_net = ipaddress.IPv4Network("198.18.0.0/15")
    cgnat_net = ipaddress.IPv4Network("100.64.0.0/10")

    for ip in candidates:
        try:
            obj = ipaddress.IPv4Address(ip)
        except ValueError:
            continue
        if obj.is_loopback or obj.is_link_local or obj.is_multicast or obj.is_unspecified:
            continue
        # 常见代理/Clash TUN (198.18.x.x) 与 CGNAT/Tailscale (100.64.x.x) 单独降权
        if obj in tun_net:
            continue
        if _is_rfc1918(obj):
            if ip not in rfc1918_ips:
                rfc1918_ips.append(ip)
        elif obj not in cgnat_net:
            if ip not in other_private_ips:
                other_private_ips.append(ip)

    ordered = rfc1918_ips + other_private_ips
    # 若仅有一个有效路由 IP 且上面被过滤，兜底保留 primary（非 127/169.254/198.18）
    if not ordered and primary:
        try:
            obj = ipaddress.IPv4Address(primary)
            if not obj.is_loopback and not obj.is_link_local and obj not in tun_net:
                ordered.append(primary)
        except ValueError:
            pass
    return ordered


def port_in_use(port: int, host: str = "127.0.0.1") -> bool:
    """探测端口是否已被占用（规避 Windows SO_REUSEADDR 静默抢占连接问题）。"""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        probe.settimeout(0.5)
        return probe.connect_ex((host, int(port))) == 0


def build_lan_info(
    bind_host: str,
    port: int,
    *,
    read_auth_enabled: bool = False,
    admin_auth_enabled: bool = False,
) -> Dict[str, Any]:
    hostname = socket.gethostname()
    lan_enabled = bind_host not in ("127.0.0.1", "localhost", "::1")
    ips = detect_lan_ipv4_addresses() if lan_enabled else []
    lan_urls = [f"http://{ip}:{port}" for ip in ips]
    mdns_url = f"http://{hostname}.local:{port}" if (lan_enabled and hostname) else ""
    if mdns_url and mdns_url not in lan_urls:
        lan_urls.append(mdns_url)

    return {
        "lan_enabled": lan_enabled,
        "bind_host": bind_host,
        "port": int(port),
        "hostname": hostname,
        "local_url": f"http://127.0.0.1:{port}",
        "primary_lan_url": f"http://{ips[0]}:{port}" if ips else "",
        "lan_ips": ips,
        "lan_urls": lan_urls,
        "mdns_url": mdns_url,
        "read_auth_enabled": read_auth_enabled,
        "admin_auth_enabled": admin_auth_enabled,
    }
