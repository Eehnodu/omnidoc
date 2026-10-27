/** 검토 › 맞춤법 검사 (F7): Windows 맞춤법 검사기 + 자주 틀리는 말 목록 */
import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Dialog } from "./DataDialogs";
import { colLetters } from "./formula/parse";

export interface SpellIssue {
  start: number;
  len: number;
  word: string;
  suggestions: string[];
  /** 1 제안 · 2 바꾸기 · 3 지우기 · 9 자주 틀리는 말 */
  action: number;
}

/** 자주 틀리는 말 (틀린 꼴 → 바른 꼴). 낱말 안 어디에 있어도 잡는다 */
const KO: [string, string][] = [
  ["됬", "됐"], ["몇일", "며칠"], ["몇 일", "며칠"], ["어떻해", "어떡해"], ["설겆이", "설거지"], ["오랫만", "오랜만"], ["역활", "역할"], ["희안", "희한"],
  ["일일히", "일일이"], ["깨끗히", "깨끗이"], ["곰곰히", "곰곰이"], ["어의없", "어이없"], ["되요", "돼요"], ["할께", "할게"], ["갈께", "갈게"], ["올께", "올게"],
  ["줄께", "줄게"], ["볼께", "볼게"], ["왠만", "웬만"], ["왠일", "웬일"], ["궂이", "굳이"], ["가르키", "가리키"], ["뵈요", "봬요"], ["건들이", "건드리"],
  ["내노라", "내로라"], ["단언컨데", "단언컨대"], ["요컨데", "요컨대"], ["설레임", "설렘"], ["되뇌이", "되뇌"], ["개거품", "게거품"], ["있슴", "있음"], ["없슴", "없음"],
  ["했슴", "했음"], ["슴니다", "습니다"], ["할려고", "하려고"], ["문안하", "무난하"], ["금새", "금세"], ["어따", "얻다"], ["않되", "안 되"], ["않돼", "안 돼"],
  ["않하", "안 하"], ["안됬", "안 됐"], ["눈쌀", "눈살"], ["뒤치닥", "뒤치다꺼"], ["애시당초", "애당초"], ["오두방정", "오도방정"], ["쉽상", "십상"],
  ["싯가", "시가"], ["어쨋든", "어쨌든"], ["회손", "훼손"],
];

const EN: [string, string][] = [
  ["teh", "the"], ["recieve", "receive"], ["seperate", "separate"], ["definately", "definitely"], ["occured", "occurred"], ["untill", "until"], ["accomodate", "accommodate"],
  ["wich", "which"], ["becuase", "because"], ["adress", "address"], ["enviroment", "environment"], ["goverment", "government"], ["tommorow", "tomorrow"], ["begining", "beginning"],
  ["beleive", "believe"], ["calender", "calendar"], ["collegue", "colleague"], ["comming", "coming"], ["embarass", "embarrass"], ["existance", "existence"], ["foward", "forward"],
  ["grammer", "grammar"], ["independant", "independent"], ["occassion", "occasion"], ["publically", "publicly"], ["recomend", "recommend"], ["refered", "referred"],
  ["succesful", "successful"], ["suprise", "surprise"], ["thier", "their"], ["wierd", "weird"], ["alot", "a lot"], ["acheive", "achieve"], ["arguement", "argument"],
  ["buisness", "business"], ["commitee", "committee"], ["concious", "conscious"], ["dissapoint", "disappoint"], ["finaly", "finally"], ["freind", "friend"], ["happend", "happened"],
  ["knowlege", "knowledge"], ["neccessary", "necessary"], ["noticable", "noticeable"], ["posession", "possession"], ["prefered", "preferred"], ["realy", "really"], ["sucess", "success"],
];

/** 자주 틀리는 말 찾기 */
export function commonErrors(text: string): SpellIssue[] {
  const out: SpellIssue[] = [];
  const lower = text.toLowerCase();
  for (const [wrong, right] of KO) {
    for (let at = text.indexOf(wrong); at >= 0; at = text.indexOf(wrong, at + wrong.length)) out.push({ start: at, len: wrong.length, word: wrong, suggestions: [right], action: 9 });
  }
  for (const [wrong, right] of EN) {
    const re = new RegExp(`\\b${wrong}\\b`, "g");
    let m: RegExpExecArray | null;
    while ((m = re.exec(lower))) {
      const orig = text.slice(m.index, m.index + wrong.length);
      const fixed = orig[0] === orig[0].toUpperCase() ? right[0].toUpperCase() + right.slice(1) : right;
      out.push({ start: m.index, len: wrong.length, word: orig, suggestions: [fixed], action: 9 });
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

/** 글들 검사: Windows 검사기 (있으면) + 자주 틀리는 말 */
export async function spellCheck(texts: string[]): Promise<{ languages: string[]; issues: SpellIssue[][] }> {
  let win: { languages: string[]; issues: SpellIssue[][] } = { languages: [], issues: texts.map(() => []) };
  try {
    const r = await invoke<{ languages: string[]; issues: SpellIssue[][] } | null>("spell_check", { texts });
    if (r && Array.isArray(r.issues)) win = r;
  } catch {
    /* Tauri 밖 · 검사기 없음 */
  }
  const issues = texts.map((t, i) => {
    const list = [...(win.issues[i] ?? [])];
    for (const e of commonErrors(t)) if (!list.some((x) => x.start < e.start + e.len && e.start < x.start + x.len)) list.push(e);
    return list.sort((a, b) => a.start - b.start);
  });
  return { languages: win.languages, issues };
}

export async function spellAdd(word: string) {
  try {
    await invoke("spell_add", { word });
  } catch {
    /* 무시 */
  }
}

export interface SpellHit {
  r: number;
  c: number;
  text: string;
  issue: SpellIssue;
}

/** 맞춤법 검사 대화 상자: 하나씩 보여 주고 바꾸기 · 무시 */
export function SpellDialog({ hits, languages, onGo, onReplace, onClose }: { hits: SpellHit[]; languages: string[]; onGo: (h: SpellHit) => void; onReplace: (h: SpellHit, to: string, all: boolean) => void; onClose: () => void }) {
  const [i, setI] = useState(0);
  const [ignored, setIgnored] = useState<Set<string>>(new Set());
  const [pick, setPick] = useState(0);
  const [custom, setCustom] = useState<string | null>(null);
  const live = hits.filter((h, k) => k >= i && !ignored.has(h.issue.word));
  const cur = live[0];
  const go = (next: number) => {
    setI(next);
    setPick(0);
    setCustom(null);
    const h = hits.slice(next).find((x) => !ignored.has(x.issue.word));
    if (h) onGo(h);
  };
  const idx = cur ? hits.indexOf(cur) : -1;
  const to = custom ?? cur?.issue.suggestions[pick] ?? "";
  const note = languages.length ? `Windows 맞춤법 사전 (${languages.join(", ")}) + 자주 틀리는 말` : "이 PC 에는 Windows 맞춤법 사전이 없어 자주 틀리는 말 목록으로 검사합니다 (Windows 설정 › 언어에서 맞춤법 검사 기능을 설치하면 사전 검사도 함께 합니다).";
  if (!cur)
    return (
      <Dialog title="맞춤법 검사" className="sheet-valid" onClose={onClose} onOk={onClose} okLabel="닫기">
        <div className="sheet-form" style={{ minHeight: 0 }}>
          <b>맞춤법 검사를 마쳤습니다.</b>
          <span className="sheet-dialog__hint">{hits.length ? `틀린 곳 ${hits.length}개를 확인했습니다.` : "틀린 곳을 찾지 못했습니다."}</span>
          <span className="sheet-dialog__hint">{note}</span>
        </div>
      </Dialog>
    );
  const before = cur.text.slice(0, cur.issue.start);
  const after = cur.text.slice(cur.issue.start + cur.issue.len);
  return (
    <Dialog
      title={`맞춤법 검사 - ${cur.issue.action === 9 ? "자주 틀리는 말" : "사전에 없는 단어"}`}
      className="sheet-spell"
      onClose={onClose}
      onOk={() => (onReplace(cur, to, false), go(idx + 1))}
      okLabel="바꾸기"
      okDisabled={!cur.issue.suggestions.length && custom === null}
      extra={
        <>
          <button onClick={() => go(idx + 1)}>한 번 무시</button>
          <button onClick={() => (setIgnored(new Set([...ignored, cur.issue.word])), go(idx + 1))}>모두 무시</button>
          <button onClick={() => (void spellAdd(cur.issue.word), setIgnored(new Set([...ignored, cur.issue.word])), go(idx + 1))}>사전에 추가</button>
          <button onClick={() => (onReplace(cur, to, true), setIgnored(new Set([...ignored, cur.issue.word])), go(idx + 1))}>모두 바꾸기</button>
        </>
      }
    >
      <div className="sheet-form" style={{ minHeight: 0 }}>
        <span className="sheet-dialog__hint">{colLetters(cur.c)}{cur.r + 1} 칸</span>
        <div className="sheet-spell__context">
          {before}
          <mark>{cur.text.slice(cur.issue.start, cur.issue.start + cur.issue.len)}</mark>
          {after}
        </div>
        <label>
          추천 단어
          <select size={5} value={custom === null ? pick : -1} onChange={(e) => (setPick(Number(e.target.value)), setCustom(null))}>
            {cur.issue.suggestions.map((s, k) => (
              <option key={k} value={k}>
                {s || "(지우기)"}
              </option>
            ))}
            {!cur.issue.suggestions.length && <option disabled>(추천 없음)</option>}
          </select>
        </label>
        <label>
          바꿀 말 (직접 고치기)
          <input value={to} onChange={(e) => setCustom(e.target.value)} />
        </label>
        <span className="sheet-dialog__hint">{note}</span>
      </div>
    </Dialog>
  );
}
