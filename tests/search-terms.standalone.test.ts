// 检索词怎么切、怎么扩同义词。实测缺陷：库里近 7 天有 5 条顶级 AI 安全新闻，搜「AI安全」「AI 安全」
// 「大模型安全」「越狱」全部 0 命中——中文没有空格，复合词整串去 LIKE 就找不到；`越狱` 与
// `jailbreak`/`提示注入` 也没串起来。这里锁住切分与同义词组的结果，同时守住精确词不被拆碎。
import assert from "node:assert/strict";
import { test } from "node:test";
import { applyEntityAliases, directMatchCondition, searchGroups, searchTerms } from "@yuanjian/backend/publication/pool";

const AI = ["ai", "大模型", "llm", "智能体", "agent"];
const JAILBREAK = ["越狱", "绕过防护", "提示注入", "jailbreak"];

test("「AI安全」按中英边界切开，AI 一段、安全一段", () => {
  assert.deepEqual(searchGroups("AI安全"), [AI, ["安全"]]);
  assert.deepEqual(searchGroups("AI 安全"), [AI, ["安全"]], "带空格的写法与不带空格的结果一致");
});

test("「大模型安全」拆成主题词与尾巴：大模型（及其同类别叫法）+ 安全", () => {
  assert.deepEqual(searchGroups("大模型安全"), [AI, ["安全"]]);
});

test("「越狱」扩成同义词组：越狱 / 绕过防护 / 提示注入 / jailbreak 任一命中即可", () => {
  assert.deepEqual(searchGroups("越狱"), [JAILBREAK]);
  assert.deepEqual(searchGroups("jailbreak"), [JAILBREAK], "反过来用英文搜也落到同一组");
});

test("衍生词也挂进同义词组：零日/供应链攻击/远程代码执行/数据泄露", () => {
  assert.deepEqual(searchGroups("零日"), [["零日", "zero-day", "0day"]]);
  assert.deepEqual(searchGroups("供应链攻击"), [["供应链攻击", "supply chain attack", "供应链投毒"]]);
  assert.deepEqual(searchGroups("远程代码执行"), [["远程代码执行", "rce", "remote code execution"]]);
  assert.deepEqual(searchGroups("数据泄露"), [["数据泄露", "data breach", "数据泄漏", "信息泄露"]]);
  assert.deepEqual(searchGroups("DDOS"), [["拒绝服务", "ddos", "denial of service"]], "英文缩写也落到同一组");
});

test("「勒索」与 ransomware 互通，中文复合词也认得出", () => {
  assert.deepEqual(searchGroups("勒索"), [["勒索", "ransomware", "勒索软件", "勒索病毒"]]);
  assert.deepEqual(searchGroups("勒索软件"), [["勒索", "ransomware", "勒索软件", "勒索病毒"]]);
});

test("编号与专有名词整段保留，不被拆碎、也不扩同义词", () => {
  assert.deepEqual(searchGroups("CVE-2026-145693"), [["cve-2026-145693"]]);
  assert.deepEqual(searchGroups("DeepSeek"), [["deepseek"]]);
  assert.deepEqual(searchGroups("GPT-6.2"), [["gpt-6.2"]]);
});

test("「元宇宙监管」只拆成两个精确片段，不被宽泛的同义词污染", () => {
  assert.deepEqual(searchGroups("元宇宙监管"), [["元宇宙"], ["监管"]]);
});

test("完整的中文主题词不拆开：「网络安全」不变成 网络 + 安全", () => {
  assert.deepEqual(searchGroups("网络安全"), [["网络安全"]]);
  assert.deepEqual(searchGroups("数据安全"), [["数据安全"]]);
});

test("LIKE 元字符统一转义，同义词摊平后用于打分", () => {
  assert.deepEqual(searchGroups("100%_x"), [["100\\%\\_x"]]);
  assert.deepEqual(searchTerms("AI安全"), [...AI, "安全"]);
  assert.deepEqual(searchTerms("越狱"), JAILBREAK);
});

test("机构全称去掉法律后缀：国家电网公司 → 国家电网，中国石油集团 → 中国石油", () => {
  assert.deepEqual(searchGroups("国家电网公司"), [["国家电网公司", "国家电网"]]);
  assert.deepEqual(searchGroups("中国石油集团"), [["中国石油集团", "中国石油"]]);
  assert.deepEqual(searchGroups("国家电网"), [["国家电网"]], "已经是简称的不再多一条");
  assert.deepEqual(searchGroups("公司"), [["公司"]], "只剩后缀时不做替换");
});

test("实体别名把官方全称与另一种写法接上（字节跳动 ⇄ ByteDance、国家电网公司 ⇄ 国家电网）", () => {
  const index = new Map<string, readonly string[]>([
    ["字节跳动", ["字节跳动", "bytedance"]],
    ["bytedance", ["字节跳动", "bytedance"]],
    ["国家电网公司", ["国家电网", "国家电网公司"]],
  ]);
  assert.deepEqual(applyEntityAliases([["字节跳动"]], index), [["字节跳动", "bytedance"]]);
  assert.deepEqual(applyEntityAliases([["国家电网公司"]], index), [["国家电网公司", "国家电网"]]);
  assert.deepEqual(applyEntityAliases([["ai", "大模型"], ["安全"]], index), [["ai", "大模型"], ["安全"]], "不在实体表里的词原样保留");
  assert.deepEqual(applyEntityAliases([["字节跳动"], ["财报"]], index), [["字节跳动", "bytedance"], ["财报"]]);
  assert.deepEqual(applyEntityAliases([["k"]], new Map([["k", ["k", "a_b"]]])), [["k", "a\\_b"]], "补进来的叫法同样做 LIKE 转义");
});

test("组间是与、组内是或：两句都要命中，任一种叫法即可", () => {
  // postgres 的 sql 片段把嵌套片段放在 args 里；这里摊平成 SQL 文本，检查连接词。
  const render = (fragment: unknown): string => {
    const query = fragment as { strings?: string[]; args?: unknown[] };
    if (!query.strings) return String(fragment);
    return query.strings.map((text, index) => text + (index < (query.args?.length ?? 0) ? render(query.args![index]) : "")).join("");
  };
  const text = render(directMatchCondition(searchGroups("AI 越狱")));
  assert.match(text, /AND/);
  assert.match(text, /OR/);
  assert.match(text, /大模型/);
  assert.match(text, /jailbreak/);
});
