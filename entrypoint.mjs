import { spawn, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { compileStrategy } from './strategy.mjs';
import { remoteSocksConfig, tagSocksLog } from './remote-socks.mjs';

const queue = 200;
const mark = '0x40000000';
const table = 'zapret_socks';
const proxy = '/usr/local/sbin/3proxy';
const children = new Set();
let installedRules = false;
let stopping = false;

function run(command, args, { input, cwd } = {}) {
  const result = spawnSync(command, args, { input, cwd, stdio: ['pipe', 'inherit', 'inherit'] });
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error(`${command} exited with ${result.status ?? result.signal}`);
}

function stop(code) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  // Stop accepting SOCKS traffic before taking down the packet handler.
  for (const child of [...children].reverse()) child.kill('SIGTERM');
  if (installedRules) {
    try {
      run('nft', ['delete', 'table', 'ip', table]);
    } catch (error) {
      console.error(error.message);
    }
  }
}

function start(command, args, { cwd, tagSocks = false } = {}) {
  const child = spawn(command, args, { cwd, stdio: ['ignore', tagSocks ? 'pipe' : 'inherit', 'inherit'] });
  if (tagSocks) {
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on('line', line => console.log(tagSocksLog(line)));
  }
  children.add(child);
  child.on('error', error => {
    console.error(error.message);
    stop(1);
  });
  child.on('exit', (code, signal) => {
    children.delete(child);
    if (!stopping) {
      console.error(`${command} stopped unexpectedly (${code ?? signal})`);
      stop(1);
    }
  });
}

function nftPorts(ranges) {
  const merged = [];
  for (const [first, last] of [...ranges].sort(([a], [b]) => a - b)) {
    const previous = merged.at(-1);
    if (previous && first <= previous[1] + 1) previous[1] = Math.max(last, previous[1]);
    else merged.push([first, last]);
  }
  return merged.map(([first, last]) => first === last ? first : `${first}-${last}`).join(', ');
}

function rules(capture) {
  const local = '{ 0.0.0.0/8, 10.0.0.0/8, 127.0.0.0/8, 169.254.0.0/16, 172.16.0.0/12, 192.168.0.0/16, 224.0.0.0/4 }';
  return `table ip ${table} {
    chain proxy_out {
      type filter hook output priority mangle; policy accept;
      oifname "lo" return
      ip daddr ${local} return
      meta mark & ${mark} != 0 return
      ct direction original tcp dport { ${nftPorts(capture.tcp)} } counter queue num ${queue}
      ct direction original udp dport { ${nftPorts(capture.udp)} } counter queue num ${queue}
    }
    chain proxy_in {
      type filter hook input priority mangle; policy accept;
      iifname "lo" return
      ip saddr ${local} return
      ct direction reply tcp sport { ${nftPorts(capture.tcp)} } counter queue num ${queue}
      ct direction reply udp sport { ${nftPorts(capture.udp)} } counter queue num ${queue}
    }
  }\n`;
}

async function waitForQueue() {
  for (let attempt = 0; attempt < 50 && !stopping; attempt++) {
    try {
      const queues = readFileSync('/proc/net/netfilter/nfnetlink_queue', 'utf8');
      if (queues.split('\n').some(line => line.trim().split(/\s+/)[0] === String(queue))) return;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    await delay(100);
  }
  if (!stopping) throw Error('NFQUEUE 200 did not appear in the container namespace');
}

async function main() {
  const mode = process.argv[2] ?? 'serve';
  if (!['serve', 'validate'].includes(mode)) throw Error('Expected serve or validate');
  const strategy = process.argv[3] ?? process.env.STRATEGY ?? 'alt13';
  const lua = strategy === 'alt14';
  const root = lua ? '/opt/flowseal2' : '/opt/flowseal';
  const engine = lua ? '/usr/local/sbin/nfqws2' : '/usr/local/sbin/nfqws';
  const compiled = compileStrategy(root, strategy);
  const args = [`--qnum=${queue}`, `--${lua ? 'fwmark' : 'dpi-desync-fwmark'}=${mark}`, ...compiled.args];
  if (mode === 'validate') console.log(JSON.stringify({ engine, ...compiled }, null, 2));
  // Flowseal's Lua loader resolves its binary files relative to the release root.
  run(engine, ['--dry-run', ...args], { cwd: root });
  if (mode === 'validate') return;

  const debug = process.env.NFQWS_DEBUG ?? '0';
  if (debug !== '0' && debug !== '1') throw Error('NFQWS_DEBUG must be 0 or 1');
  console.log(`[zapret] strategy=${strategy} engine=${lua ? 'nfqws2' : 'nfqws'} queue=${queue} debug=${debug}`);
  const configPath = '/run/zapret-3proxy.cfg';
  writeFileSync(configPath, remoteSocksConfig(process.env), { mode: 0o600 });
  start(engine, [`--debug=${debug}`, ...args], { cwd: root });
  await waitForQueue();
  if (stopping) return;
  run('nft', ['-f', '-'], { input: rules(compiled.capture) });
  installedRules = true;
  console.log(`[zapret] NFQUEUE ${queue} ready; tcp_ports=${nftPorts(compiled.capture.tcp)}; udp_ports=${nftPorts(compiled.capture.udp)}`);
  const relay = `${process.env.SOCKS_UDP_ADVERTISE_ADDR}:${process.env.SOCKS_UDP_PORT_RANGE}`;
  console.log(`[zapret] starting 3proxy tcp_listener=0.0.0.0:1080 udp_relay=${relay} auth=required`);
  start(proxy, [configPath], { tagSocks: true });
}

process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));
main().catch(error => {
  console.error(error.message);
  stop(1);
});
