#!/usr/bin/env node
import http from "node:http";
import { createInterface } from "node:readline";

function call(name,args={}) {
  return new Promise((resolve,reject) => {
    const req = http.request({
      socketPath:process.env.ALOHA_AGENT_SOCKET || "/run/aloha/guidance/studio.sock",
      path:"/",method:"POST",signal:AbortSignal.timeout(name === "test" ? 600000 : 30000)
    },res => {
      let data = "";
      res.setEncoding("utf8");
      res.on("data",chunk => data+=chunk);
      res.on("error",reject);
      res.on("end",() => {
        try {
          const result = JSON.parse(data);
          if (result.error) reject(Error(result.error));
          else resolve(result.value);
        } catch { reject(Error("Invalid Studio response")); }
      });
    });
    req.on("error",reject);
    req.end(JSON.stringify({name,args}));
  });
}

const [command, ...values] = process.argv.slice(2);
if (command === "mcp") {
  const supported = ["2025-11-25","2025-06-18","2025-03-26","2024-11-05"];
  for await (const line of createInterface({input:process.stdin})) {
    let msg;
    const reply = fields => console.log(JSON.stringify({jsonrpc:"2.0",id:msg?.id ?? null,...fields}));
    try { msg = JSON.parse(line); }
    catch { reply({error:{code:-32700,message:"Parse error"}}); continue; }
    if (msg?.jsonrpc !== "2.0" || typeof msg.method !== "string") {
      reply({error:{code:-32600,message:"Invalid request"}}); continue;
    }
    if (msg.id === undefined) continue;
    const {method,params} = msg;
    try {
      if (method === "initialize") reply({result:{
        protocolVersion:supported.includes(params?.protocolVersion) ? params.protocolVersion : supported[0],
        capabilities:{tools:{}},serverInfo:{name:"aloha-local",version:"1.0.0"}
      }});
      else if (method === "ping") reply({result:{}});
      else if (method === "tools/list") reply({result:{tools:await call("tools/list")}});
      else if (method === "tools/call" && params?.name && params.name !== "tools/list")
        reply({result:{content:[{type:"text",text:JSON.stringify(await call(params.name,params.arguments))}]}});
      else reply({error:{code:-32601,message:"Unknown method"}});
    } catch (err) {
      if (method === "tools/call") reply({result:{isError:true,content:[{type:"text",text:err.message}]}});
      else reply({error:{code:-32603,message:"Studio unavailable"}});
    }
  }
} else {
  try {
    const tools = await call("tools/list");
    const tool = tools.find(item => item.name === command);
    if (!tool) {
      for (const entry of tools) console.log(entry.name, Object.keys(entry.inputSchema.properties).join(" "), "—", entry.description);
      console.log("mcp — serve these tools over MCP stdio");
      if (command && command !== "--help") process.exitCode = 1;
    } else {
      const keys = Object.keys(tool.inputSchema.properties);
      if (values.length > keys.length) throw Error("Too many arguments");
      console.log(JSON.stringify(await call(command,Object.fromEntries(values.map((v,i)=>[keys[i],v]))),null,2));
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
