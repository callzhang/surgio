# {{ downloadUrl }}

# Port of HTTP(S) proxy server on the local end
port: 7890

# Port of SOCKS5 proxy server on the local end
# socks-port: 7891

# Transparent proxy server port for Linux and macOS (Redirect TCP and TProxy UDP)
redir-port: 7892

# Transparent proxy server port for Linux (TProxy TCP and TProxy UDP)
tproxy-port: 7893

# HTTP(S) and SOCKS4(A)/SOCKS5 server on the same port
mixed-port: 7890

# Set to true to allow connections to the local-end server from
# other LAN IP addresses
allow-lan: true

# This is only applicable when `allow-lan` is `true`
bind-address: '*'

# Clash router working mode
mode: rule

# Clash by default prints logs to STDOUT
log-level: warning

# When set to false, resolver won't translate hostnames to IPv6 addresses
ipv6: false

# RESTful web API listening address
external-controller: 127.0.0.1:9090

profile:
  store-selected: true
  store-fake-ip: true

tun:
  enable: false
  stack: system
  auto-route: true
  auto-redir: true
  auto-detect-interface: true

{% if customParams.dns %}
dns:
  enable: false
  listen: 0.0.0.0:53
  ipv6: true
  enhanced-mode: fake-ip
  fake-ip-range: 198.18.0.1/16
  fake-ip-filter:
    - '*.lan'
    - localhost
  nameserver:
    - 114.114.114.114
    - 223.5.5.5
    - 119.29.29.29
    - dhcp://en0
  fallback:
    - tcp://1.1.1.1
    - https://cloudflare-dns.com/dns-query
    - tls://1.1.1.1:853
    - tls://1.0.0.1:853
    - https://1.1.1.1/dns-query
    - https://1.0.0.1/dns-query
    - tls://8.8.8.8:853
    - tls://8.8.4.4:853
    - https://dns.google/dns-query
  fallback-filter:
    geoip: true
    geoip-code: CN
    ipcidr:
      - 240.0.0.0/4
    domain:
      - '+.google.com'
      - '+.facebook.com'
      - '+.youtube.com'
      - '+.openai.com'
  nameserver-policy:
    '+.openai.com': '8.8.8.8'
{% endif %}

#-------------------#

proxies: 
{{ getClashNodes(nodeList) | yaml }}

proxy-groups:
- type: url-test
  name: 🇸🇬 SG
  proxies: {{ getClashNodeNames(nodeList, singaporeFilter) | json }}
  url: {{ proxyTestUrl }}
  interval: 3600
  tolerance: 100
- type: url-test
  name: 🇯🇵 JP
  proxies: {{ getClashNodeNames(nodeList, customFilters.JPFilter) | json }}
  url: {{ proxyTestUrl }}
  interval: 3600
  tolerance: 100
- type: url-test
  name: 🇰🇷 KR
  proxies: {{ getClashNodeNames(nodeList, koreaFilter) | json }}
  url: {{ proxyTestUrl }}
  interval: 36000
  tolerance: 100
- type: url-test
  name: 🌐 Web3 # 新加坡/日本/韩国代理组
  proxies: [🇸🇬 SG, 🇯🇵 JP, 🇰🇷 KR]
  url: {{ proxyTestUrl }}
  interval: 600
  tolerance: 50

rule-providers:
  web3:
    type: http
    behavior: classical
    format: text
    url: "https://raw.githubusercontent.com/enriquephl/QuantumultX_config/main/ClashRuleSet/Clash/Web3.list"
    path: ./ruleset/web3.list
    interval: 86400
  private:
    type: http
    behavior: domain
    url: "https://cdn.jsdelivr.net/gh/Loyalsoldier/clash-rules@release/private.txt"
    path: ./ruleset/private.yaml
    interval: 86400

rules:
# -------------------------- Web3 --------------------------
- RULE-SET,web3,🌐 Web3
#--------------------------- direct ---------------------------
- GEOIP,CN,DIRECT
- DOMAIN-SUFFIX,local,DIRECT
- IP-CIDR,127.0.0.0/8,DIRECT
- IP-CIDR,172.16.0.0/12,DIRECT
- IP-CIDR,192.168.0.0/16,DIRECT
- IP-CIDR,10.0.0.0/8,DIRECT
- IP-CIDR,100.64.0.0/10,DIRECT
- IP-CIDR6,::1/128,DIRECT
- IP-CIDR6,fc00::/7,DIRECT
- IP-CIDR6,fe80::/10,DIRECT
- IP-CIDR6,fd00::/8,DIRECT
- DOMAIN-SUFFIX,asus.com, DIRECT
- DOMAIN-SUFFIX,acl4ssr,DIRECT
- DOMAIN-SUFFIX,ip6-localhost,DIRECT
- DOMAIN-SUFFIX,ip6-loopback,DIRECT
- DOMAIN-SUFFIX,local,DIRECT
- DOMAIN-SUFFIX,localhost,DIRECT
- DOMAIN,router.asus.com,DIRECT
- DOMAIN-SUFFIX,hiwifi.com,DIRECT
- DOMAIN-SUFFIX,leike.cc,DIRECT
- DOMAIN-SUFFIX,miwifi.com,DIRECT
- DOMAIN-SUFFIX,my.router,DIRECT
- DOMAIN-SUFFIX,p.to,DIRECT
- DOMAIN-SUFFIX,peiluyou.com,DIRECT
- DOMAIN-SUFFIX,phicomm.me,DIRECT
- DOMAIN-SUFFIX,routerlogin.com,DIRECT
- DOMAIN-SUFFIX,tendawifi.com,DIRECT
- DOMAIN-SUFFIX,zte.home,DIRECT
- RULE-SET,private,DIRECT

# Final
- MATCH,DIRECT

