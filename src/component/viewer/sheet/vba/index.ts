/** 매크로 실행 입구: 통합 문서 + 매크로 이름 → 바뀐 통합 문서 · 출력 · 오류 */
import { Range, VbaModule, Workbook } from "../../../../types/sheet";
import { ExcelState, excelHost, RangeObj } from "./excel";
import { Ui, VbaRunError, VbaRuntime } from "./run";
import { Args, VbError } from "./values";

export interface MacroRun {
  wb: Workbook;
  active: number;
  sel: { s: number; rg: Range; cell: { r: number; c: number } };
  output: string[];
  error?: { message: string; module?: string; line?: number; number?: number };
  statusBar?: string | false;
}

export interface MacroInput {
  wb: Workbook;
  active: number;
  sel: { rg: Range; cell: { r: number; c: number } };
  fileName: string;
  ui?: Partial<Ui>;
}

function browserUi(out: string[], ui?: Partial<Ui>): Ui {
  return {
    msgbox:
      ui?.msgbox ??
      ((text, buttons, title) => {
        const kind = buttons & 7;
        if (typeof window === "undefined") return kind === 4 || kind === 3 ? 6 : 1;
        const label = `${title}\n\n${text}`;
        if (kind === 0) {
          window.alert(label);
          return 1;
        }
        const yes = window.confirm(label);
        if (kind === 4 || kind === 3) return yes ? 6 : 7;
        if (kind === 5) return yes ? 4 : 2;
        if (kind === 2) return yes ? 3 : 5;
        return yes ? 1 : 2;
      }),
    inputbox: ui?.inputbox ?? ((prompt, title, def) => (typeof window === "undefined" ? def : window.prompt(`${title}\n\n${prompt}`, def))),
    print: (line) => {
      out.push(line);
      ui?.print?.(line);
    },
  };
}

function setup(input: MacroInput) {
  const sel = { s: input.active, rg: input.sel.rg, cell: input.sel.cell };
  const st = new ExcelState(input.wb, input.active, sel, input.fileName);
  const out = st.output;
  const ui = browserUi(out, input.ui);
  const rt = new VbaRuntime(
    (input.wb.macros ?? []).map((m) => ({ name: m.name, code: m.code })),
    excelHost(st),
    ui,
  );
  st.rt = rt;
  return { st, rt };
}

function finish(st: ExcelState, error?: MacroRun["error"]): MacroRun {
  return { wb: st.fresh(), active: st.active, sel: st.sel, output: st.output, error, statusBar: st.statusBar };
}

function asError(e: unknown): MacroRun["error"] {
  if (e instanceof VbaRunError) return { message: e.message, module: e.module, line: e.line };
  if (e instanceof VbError) return { message: `런타임 오류 '${e.number}':\n${e.message}`, number: e.number, line: (e as VbError & { line?: number }).line };
  return { message: e instanceof Error ? e.message : String(e) };
}

/** 매크로 실행 ("모듈.이름" 또는 "이름") */
export function runMacro(input: MacroInput, name: string): MacroRun {
  let ctx: ReturnType<typeof setup>;
  try {
    ctx = setup(input);
  } catch (e) {
    return { wb: input.wb, active: input.active, sel: { s: input.active, ...input.sel }, output: [], error: asError(e) };
  }
  try {
    ctx.rt.run(name);
    return finish(ctx.st);
  } catch (e) {
    return finish(ctx.st, asError(e));
  }
}

/** 이벤트 프로시저 (Workbook_Open · Worksheet_Change(Target) …) 가 있으면 실행 */
export function fireEvent(input: MacroInput, module: string, proc: string, target?: { s: number; rg: Range }): MacroRun | null {
  const mod = input.wb.macros?.find((m) => m.name.toLowerCase() === module.toLowerCase());
  if (!mod || !new RegExp(`\\bSub\\s+${proc}\\b`, "i").test(mod.code)) return null;
  let ctx: ReturnType<typeof setup>;
  try {
    ctx = setup(input);
  } catch (e) {
    return { wb: input.wb, active: input.active, sel: { s: input.active, ...input.sel }, output: [], error: asError(e) };
  }
  try {
    const args = target ? [new RangeObj(ctx.st, input.wb.sheets[target.s].sheetId, target.rg)] : [];
    ctx.rt.run(`${mod.name}.${proc}`, args);
    return finish(ctx.st);
  } catch (e) {
    return finish(ctx.st, asError(e));
  }
}

/** 직접 실행 창: 문 한 줄 (? 식 은 Debug.Print) */
export function runImmediate(input: MacroInput, line: string): MacroRun {
  const code = line.trim().startsWith("?") ? `Debug.Print ${line.trim().slice(1)}` : line;
  const wb: Workbook = { ...input.wb, macros: [...(input.wb.macros ?? []), { name: "__Immediate", kind: "standard", code: `Sub __Run()\n${code}\nEnd Sub` }] };
  const out = runMacro({ ...input, wb }, "__Immediate.__Run");
  return { ...out, wb: { ...out.wb, macros: input.wb.macros } };
}

/** 모듈 목록 반영. 새 VBA 프로젝트면 ThisWorkbook · 시트 문서 모듈과 시트 코드 이름을 만든다 (Excel 처럼) */
export function withMacros(wb: Workbook, mods: VbaModule[]): Workbook {
  if (mods.some((m) => m.kind === "document")) return { ...wb, macros: mods, macrosEdited: true };
  const used = new Set(mods.map((m) => m.name.toLowerCase()));
  used.add("thisworkbook");
  const sheets = wb.sheets.map((sh, i) => {
    if (sh.codeName || sh.kind) return sh;
    let n = i + 1;
    while (used.has(`sheet${n}`)) n++;
    used.add(`sheet${n}`);
    return { ...sh, codeName: `Sheet${n}`, dirty: true };
  });
  const docs: VbaModule[] = [{ name: "ThisWorkbook", kind: "document", code: "", edited: true }, ...sheets.filter((x) => !x.kind && x.codeName).map((x) => ({ name: x.codeName!, kind: "document" as const, code: "", edited: true }))];
  return { ...wb, sheets, macros: [...docs, ...mods], macrosEdited: true };
}

export { Args };
