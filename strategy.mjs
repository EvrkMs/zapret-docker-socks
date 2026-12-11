import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';

export const strategies = new Map([
  ['exp', 'general (EXP).bat'],
  ['alt13', 'general (ALT13).bat'],
  ['alt14', 'general (ALT14).bat'],
]);

const listOptions = new Set(['hostlist', 'hostlist-exclude', 'ipset', 'ipset-exclude']);
const payloadOptions = new Set([
  'dpi-desync-fake-quic', 'dpi-desync-fake-discord', 'dpi-desync-fake-stun',
  'dpi-desync-fake-unknown-udp', 'dpi-desync-fake-unknown', 'dpi-desync-fake-tls',
  'dpi-desync-fake-http', 'dpi-desync-split-seqovl-pattern',
]);
const valueOptions = new Set([
  'filter-tcp', 'filter-udp', 'filter-l7', 'hostlist-domains', 'hostlist-exclude-domains',
  'ip-id', 'dpi-desync', 'dpi-desync-repeats', 'dpi-desync-any-protocol', 'dpi-desync-cutoff',
  'dpi-desync-split-seqovl', 'dpi-desync-split-pos', 'dpi-desync-fooling',
  'dpi-desync-hostfakesplit-mod',
]);
const luaOptions = new Set(['payload', 'lua-desync']);

export function portRanges(value) {
  return value.split(',').map(part => {
    if (!/^\d{1,5}(?:-\d{1,5})?$/.test(part)) throw Error(`Invalid port range: ${part}`);
    const [first, last = first] = part.split('-').map(Number);
    if (first < 1 || last < first || last > 65535) throw Error(`Invalid port range: ${part}`);
    return [first, last];
  });
}

function readAsset(root, folder, name) {
  const directory = realpathSync(join(root, folder));
  const path = realpathSync(join(directory, name));
  if (path !== join(directory, name) || !statSync(path).isFile()) {
    throw Error(`Expected a regular release file: ${folder}/${name}`);
  }
  return { path, bytes: readFileSync(path) };
}

function validateList(name, bytes) {
  const entries = bytes.toString('utf8').replace(/^\uFEFF/, '').split(/\r?\n/)
    .map(line => line.trim()).filter(line => line && !line.startsWith('#'));
  if (!entries.length) throw Error(`Empty list: ${name}`);
  for (const entry of entries) {
    if (!/^\^?[a-z0-9_][a-z0-9_.-]*$/i.test(entry)) {
      throw Error(`Invalid domain in ${name}: ${entry}`);
    }
  }
}

export function compileStrategy(root, strategy) {
  const filename = strategies.get(strategy);
  if (!filename) throw Error(`Unsupported strategy: ${strategy}. Choose ${[...strategies.keys()].join(', ')}.`);
  const lua = strategy === 'alt14';
  const script = readFileSync(join(root, filename), 'utf8');
  const lines = script.replace(/\^[ \t]*\r?\n(?:[ \t]*\r?\n)*/g, ' ').split(/\r?\n/);
  const commands = lines.filter(line => /^\s*start\s/i.test(line));
  const launch = /^\s*start\s+"[^"]*"\s+\/min\s+"%BIN%(winws2?)\.exe"\s+(.+)$/i.exec(commands[0] ?? '');
  if (commands.length !== 1 || launch?.[1] !== (lua ? 'winws2' : 'winws')) {
    throw Error(`Unexpected engine in ${filename}`);
  }

  const profiles = [];
  let profile = [];
  const capture = {};
  const assets = new Map();
  const globalArgs = [];
  function asset(folder, file) {
    const { path, bytes } = readAsset(root, folder, file);
    if (folder === 'lists') validateList(file, bytes);
    else if (!bytes.length || (folder === 'bin' && bytes.length > 9216)) throw Error(`Invalid asset size: ${file}`);
    assets.set(`${folder}/${file}`, {
      size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
    });
    return { path, bytes };
  }

  const body = launch[2];
  const tokens = body.match(/(?:[^\s"]|"[^"]*")+/g) ?? [];
  if (tokens.map(token => token.replace(/\s/g, '')).join('') !== body.replace(/\s/g, '')) {
    throw Error(`Malformed quoting in ${filename}`);
  }
  for (const token of tokens) {
    if (token === '--new' && profile.length) {
      profiles.push(profile);
      profile = [];
      continue;
    }
    const option = /^--([a-z0-9-]+)=(?:(@?)"([^"]+)"|([^"\s]+))$/.exec(token);
    if (!option) throw Error(`Unsupported BAT argument: ${token}`);
    const [, name, prefix, quoted, plain] = option;
    const value = plain ?? prefix + quoted;

    const captureOption = /^wf-(tcp|udp)(-out)?$/.exec(name);
    if (captureOption && Boolean(captureOption[2]) === lua) {
      const protocol = captureOption[1];
      if (capture[protocol] || profile.length || profiles.length) throw Error(`Unexpected capture option: ${name}`);
      const gameVariable = protocol === 'tcp' ? '%GameFilterTCP%' : '%GameFilterUDP%';
      capture[protocol] = portRanges(value.split(',').filter(port => port !== gameVariable).join(','));
      continue;
    }
    if (lua && !profile.length && !profiles.length && name === 'debug' && value === '0') continue;
    if (lua && !profile.length && !profiles.length && name === 'lua-init') {
      const ref = /^@%LUA%([a-z0-9-]+\.lua)$/.exec(value);
      if (!ref) throw Error(`Invalid Lua file reference: ${value}`);
      const { path, bytes } = asset('lua', ref[1]);
      if (ref[1] === 'blobs.lua') {
        // The release loader requires every file in its table, even unused blobs.
        const files = [...bytes.toString('utf8').matchAll(/^\s*\w+\s*=\s*"([a-z0-9_.-]+\.bin)"\s*,/gmi)];
        if (!files.length) throw Error('Empty blob table in blobs.lua');
        for (const [, file] of files) asset('bin', file);
      }
      globalArgs.push(`--lua-init=@${path}`);
      continue;
    }
    profile.push({ name, value, token });
  }
  if (!capture.tcp || !capture.udp || !profile.length) throw Error(`Incomplete strategy: ${filename}`);
  profiles.push(profile);

  const activeProfiles = profiles.filter(options => !options.some(({ name, value }) =>
    (lua && name === 'template') ||
    (name === 'filter-tcp' && value === '%GameFilterTCP%') ||
    (name === 'filter-udp' && value === '%GameFilterUDP%')));
  const args = activeProfiles.flatMap((options, index) => {
    const compiled = options.flatMap(({ name, value, token }) => {
      const isList = listOptions.has(name);
      // Keep the earlier Google-specific profile, with an unrestricted fallback.
      if (isList && !(name === 'hostlist' && value === '%LISTS%list-google.txt')) return [];
      if (name === 'hostlist-domains' || name === 'hostlist-exclude-domains') return [];
      if (lua && name === 'import') return []; // The imported exclusion templates were removed.
      if (lua && name === 'name' && /^[a-z0-9 ]+$/i.test(value)) return [`--name=${value}`];
      if (isList || payloadOptions.has(name)) {
        const ref = (isList ? /^%LISTS%([a-z0-9_.-]+\.txt)$/i : /^%BIN%([a-z0-9_.-]+\.bin)$/i).exec(value);
        if (!ref) throw Error(`Invalid release file reference: ${value}`);
        const folder = isList ? 'lists' : 'bin';
        const { path } = asset(folder, ref[1]);
        return [`--${name}=${isList ? path : `@${path}`}`];
      }
      if (!(valueOptions.has(name) || (lua && luaOptions.has(name))) || !/^[a-z0-9_.,=:+-]+$/i.test(value)) {
        throw Error(`Unsupported winws option: ${token}`);
      }
      if (name === 'filter-tcp' || name === 'filter-udp') portRanges(value);
      return [`--${name}=${value}`];
    });
    return index === 0 ? compiled : ['--new', ...compiled];
  });
  return { filename, args: [...globalArgs, ...args], capture, assets: Object.fromEntries(assets) };
}
