import { strict as assert } from "node:assert";
import { test } from "node:test";
import { toPlainText, walkTree, type MarkmapNode } from "@markmap/core";
import { parseMindmap } from "./mindmap";

const title = (node: MarkmapNode) => toPlainText(node.content);

test("导图解析保留同名分支、跳级标题和混合列表", () => {
  const tree = parseMindmap(
    "# 观察计划\n## 上午\n#### 记录\n- **位置**\n  - 北门\n## 下午\n### 记录\n1. 选点\n2. 复核"
  );
  const labels: string[] = [];
  const ids = new Set<string>();
  walkTree(tree, (node) => {
    labels.push(title(node));
    ids.add(node.id);
  });
  assert.deepEqual(labels, ["观察计划", "上午", "记录", "位置", "北门", "下午", "记录", "选点", "复核"]);
  assert.equal(ids.size, labels.length);
  assert.deepEqual(tree.children.map(title), ["上午", "下午"]);
});

test("旧记录缺少一级标题时保留首段，单分支不增加空白层", () => {
  assert.equal(title(parseMindmap("只有一句话")), "只有一句话");
  assert.equal(title(parseMindmap("## 仅有二级标题")), "仅有二级标题");
  const tree = parseMindmap("今日计划\n\n- 说明\n  - 结论");
  assert.equal(title(tree), "今日计划");
  assert.equal(title(tree.children[0].children[0]), "结论");
  const multi = parseMindmap("# 甲\n### 东\n# 乙\n### 西");
  assert.deepEqual(multi.children.map(title), ["甲", "乙"]);
});

test("导图将远程图片替换为图注，同时保留文字链接与行内格式", () => {
  const tree = parseMindmap([
    "# **阅读**记录",
    "## [参考手册](https://example.org/manual)",
    "### ![插图](https://example.org/cover.png)",
    "## 使用 <b>普通</b> 纸张",
    "",
    '附注 <img alt="地图" src="https://example.org/map.png">'
  ].join("\n"));
  assert.equal(title(tree), "阅读记录");
  assert.equal(tree.content[0].type, "strong");
  assert.equal(tree.children[0].content[0].type, "link");
  assert.equal(title(tree.children[0].children[0]), "插图");
  assert.equal(title(tree.children[1]), "使用 普通 纸张");
  assert.match(JSON.stringify(tree.children[1].notes), /地图/);
  assert.doesNotMatch(JSON.stringify(tree), /\.png|<b>/);
});
