'use strict';

function required(env, name) {
  const value = env[name];
  if (value === undefined || value === '') {
    throw new Error(`${name} is required`);
  }
  return value;
}

async function apiRequest(fetchImpl, url, token) {
  let response;
  try {
    response = await fetchImpl(url, {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch {
    throw new Error('Cloudflare API request failed');
  }
  if (!response.ok) {
    throw new Error(`Cloudflare API request failed with status ${response.status}`);
  }
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new Error('Cloudflare API response is invalid');
  }
  if (payload.success !== true) throw new Error('Cloudflare API request failed');
  return payload.result;
}

async function verifyDnsAndEdge({
  env = process.env,
  fetchImpl = globalThis.fetch,
  stdout = process.stdout,
}) {
  const host = required(env, 'STARDUST_PUBLIC_HOST');
  const tunnelId = required(env, 'CLOUDFLARE_TUNNEL_ID');
  const token = env.CLOUDFLARE_DNS_API_TOKEN;
  if (token === undefined || token === '') {
    throw new Error(
      'CLOUDFLARE_DNS_API_TOKEN is required; provide Dashboard/Chrome evidence before edge test'
    );
  }

  const zones = await apiRequest(
    fetchImpl,
    'https://api.cloudflare.com/client/v4/zones?status=active&per_page=50',
    token
  );
  const matchingZones = zones.filter(
    zone => host === zone.name || host.endsWith(`.${zone.name}`)
  );
  if (matchingZones.length !== 1) {
    throw new Error('Cloudflare zone could not be determined');
  }
  const zoneId = matchingZones[0].id;
  const query = new URLSearchParams({ type: 'CNAME', name: host });
  const records = await apiRequest(
    fetchImpl,
    `https://api.cloudflare.com/client/v4/zones/${encodeURIComponent(zoneId)}/dns_records?${query}`,
    token
  );
  const expectedContent = `${tunnelId}.cfargotunnel.com`;
  const exact =
    records.length === 1 &&
    records[0].type === 'CNAME' &&
    records[0].name === host &&
    records[0].content === expectedContent &&
    records[0].proxied === true;
  if (!exact) throw new Error('Cloudflare DNS record does not match');

  const edge = await fetchImpl(`https://${host}/`, { redirect: 'manual' });
  if (
    edge.status !== 404 ||
    edge.headers.get('server')?.toLowerCase() !== 'cloudflare' ||
    !edge.headers.get('cf-ray')
  ) {
    throw new Error('Cloudflare edge verification failed');
  }
  stdout.write('Cloudflare DNS and edge verified\n');
}

module.exports = { verifyDnsAndEdge };

if (require.main === module) {
  verifyDnsAndEdge({}).catch(error => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}
