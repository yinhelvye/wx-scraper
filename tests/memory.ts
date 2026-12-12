import { createRequire } from "node:module";
import assert from "node:assert/strict";

// 执行生产 Lua。仅替换 Redis 命令和 REST 传输，不另写一份业务逻辑。
const { lua, lauxlib, lualib, to_luastring: str, to_jsstring: js } = createRequire(import.meta.url)("fengari");

export class Memory {
  values = new Map<string, string>();
  lists = new Map<string, string[]>();
  ttl = new Map<string, number>();
  calls = 0;
  fail = (_cmd: string, _key: string) => false;
  after = (_cmd: string, _args: string[]) => {};
  private L = lauxlib.luaL_newstate();

  constructor() {
    const L = this.L;
    lualib.luaL_openlibs(L);
    lua.lua_newtable(L);
    lua.lua_pushjsfunction(L, () => {
      const args = Array.from({ length: lua.lua_gettop(L) }, (_, i) => js(lua.lua_tostring(L, i + 1)));
      const [cmd, ...params] = args;
      const result = this.command(cmd, params);
      if (typeof result === "number") lua.lua_pushinteger(L, result);
      else if (result === null) lua.lua_pushboolean(L, false);
      else lua.lua_pushstring(L, str(String(result)));
      return 1;
    });
    lua.lua_setfield(L, -2, str("call"));
    lua.lua_setglobal(L, str("redis"));
  }

  private eval([script, count, ...args]: string[]) {
    const L = this.L;
    const set = (name: string, values: string[]) => {
      lua.lua_newtable(L);
      values.forEach((v, i) => {
        lua.lua_pushstring(L, str(v));
        lua.lua_rawseti(L, -2, i + 1);
      });
      lua.lua_setglobal(L, str(name));
    };
    set("KEYS", args.slice(0, Number(count)));
    set("ARGV", args.slice(Number(count)));
    if (lauxlib.luaL_dostring(L, str(script)) !== lua.LUA_OK) {
      const reason = lua.lua_tostring(L, -1);
      lua.lua_settop(L, 0);
      throw new Error(reason ? js(reason) : "模拟存储异常");
    }
    const result = lua.lua_isinteger(L, -1) ? lua.lua_tointeger(L, -1) : js(lua.lua_tostring(L, -1));
    lua.lua_settop(L, 0);
    return result;
  }

  command(cmd: string, args: string[]): unknown {
    cmd = cmd.toUpperCase();
    const [k, v, ...opts] = args;
    if (this.fail(cmd, k)) throw Error("SENTINEL_STORAGE");
    const list = this.lists.get(k) ?? [];
    switch (cmd) {
      case "EVAL": return this.eval(args);
      case "GET": return this.values.get(k) ?? null;
      case "MGET": return args.map(x => this.values.get(x) ?? null);
      case "SET": {
        const flags = opts.map(x => x.toUpperCase());
        if (flags.includes("NX") && this.values.has(k)) return null;
        this.values.set(k, v);
        if (!flags.includes("KEEPTTL")) this.ttl.delete(k);
        for (const unit of ["EX", "PX"]) {
          if (flags.includes(unit)) this.ttl.set(k, Number(opts[flags.indexOf(unit) + 1]) * (unit === "EX" ? 1000 : 1));
        }
        return "OK";
      }
      case "MSET":
        for (let i = 0; i < args.length; i += 2) this.values.set(args[i], args[i + 1]);
        return "OK";
      case "INCR": {
        const n = Number(this.values.get(k) ?? 0) + 1;
        this.values.set(k, String(n));
        return n;
      }
      case "EXPIRE": this.ttl.set(k, Number(v) * 1000); return 1;
      case "EXISTS": return Number(this.values.has(k));
      case "DEL": return args.filter(x => this.values.delete(x)).length;
      case "LPUSH": this.lists.set(k, [v, ...list]); return list.length + 1;
      case "LTRIM": this.lists.set(k, list.slice(Number(v), Number(opts[0]) + 1)); return "OK";
      case "LLEN": return list.length;
      case "LRANGE": return list.slice(Number(v), Number(opts[0]) + 1);
      case "SADD": this.lists.set(k, [...new Set([...list, v])]); return 1;
      case "SREM": this.lists.set(k, list.filter(x => x !== v)); return 1;
      case "SSCAN": return ["0", list];
      default: throw Error("未知模拟命令 " + cmd);
    }
  }

  fetch: typeof fetch = async (url, init) => {
    assert.equal(String(url), "https://memory.invalid");
    this.calls++;
    const [cmd, ...args] = JSON.parse(String(init?.body)).map(String);
    const result = this.command(cmd, args);
    this.after(cmd.toUpperCase(), args);
    return Response.json({ result });
  };
}
