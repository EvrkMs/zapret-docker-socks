import { isIPv4 } from 'node:net';

export function tagSocksLog(line) {
  const event = /^\[socks5\] .*? event=(CONNECT|UDPMAP|UDPASSOC)\b/.exec(line)?.[1];
  if (!event) return line;
  return line.replace('[socks5]', event === 'CONNECT' ? '[socks5] [tcp]' : '[socks5] [udp]');
}

export function remoteSocksConfig(env) {
  const { SOCKS_UDP_ADVERTISE_ADDR: address, SOCKS_UDP_PORT_RANGE: range,
    SOCKS_UDP_USERNAME: username, SOCKS_UDP_PASSWORD: password } = env;
  if (!isIPv4(address) || address === '0.0.0.0') {
    throw Error('SOCKS_UDP_ADVERTISE_ADDR must be a reachable IPv4 address');
  }
  const ports = /^(\d{1,5})-(\d{1,5})$/.exec(range ?? '');
  if (!ports || Number(ports[1]) < 1024 || Number(ports[1]) >= Number(ports[2]) || Number(ports[2]) > 65535) {
    throw Error('Invalid SOCKS_UDP_PORT_RANGE');
  }
  // Only accept literal tokens in the 3proxy configuration syntax.
  if (![username, password].every(value => typeof value === 'string' && /^[A-Za-z0-9_.-]{1,255}$/.test(value))) {
    throw Error('SOCKS_UDP_USERNAME and SOCKS_UDP_PASSWORD must use letters, digits, dot, underscore or hyphen');
  }

  return `log
logformat "-%+_G[socks5] %Y-%m-%dT%H:%M:%S.%.Z result=%E client=%C:%c remote=%R:%r in_bytes=%I out_bytes=%O duration_ms=%D event=%T"
maxconn 32
users ${username}:CL:${password}
auth strong
allow ${username}
parent 1000 intport 0.0.0.0 ${range}
setgid 65534
setuid 65534
socks -4 -i0.0.0.0 -p1080 -Ni${address}
`;
}
