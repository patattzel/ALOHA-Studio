import { directBackend, policyBackend } from "unkernel/node";
import ipaddr from "ipaddr.js";

// A DNS query never leaves the guest unless a connection passes the SNI check.
// Pin the resulting address. Do not delegate UDP, ping or raw DNS to the host.
export function agentNetwork(hosts, upstream = directBackend()) {
  const targets = new Map(hosts.map((name, i) => [name, "198.18.0." + (i + 1)]));
  return policyBackend({
    connect: (addr, events) => upstream.connect(addr, events),
    lookup: async name => targets.has(name) ? [targets.get(name)] : []
  }, info => approvedDestination(targets,info,upstream));
}

export async function approvedDestination(targets,info,upstream) {
  if (info.transport !== "tcp" || info.port !== 443 || info.protocol !== "tls" ||
      !targets.has(info.name) || targets.get(info.name) !== info.host) return false;
  const records = await upstream.lookup(info.name);
  const host = records.find(ip => ipaddr.IPv4.isValidFourPartDecimal(ip) &&
    ipaddr.parse(ip).range() === "unicast");
  return host ? {host} : false;
}
