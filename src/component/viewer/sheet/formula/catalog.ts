/** 함수 목록: 이름 · 범주 · 쓰는 법 · 설명 (함수 마법사 · 자동 완성 · 인수 도움말) */

export type Category = "수학/삼각" | "통계" | "논리" | "텍스트" | "날짜/시간" | "찾기/참조" | "정보" | "재무";

export interface FunctionInfo {
  name: string;
  category: Category;
  /** 인수 목록 (선택 인수는 [ ]) */
  args: string[];
  desc: string;
}

const f = (name: string, category: Category, args: string, desc: string): FunctionInfo => ({ name, category, args: args ? args.split(",").map((a) => a.trim()) : [], desc });

export const CATALOG: FunctionInfo[] = [
  // 수학/삼각
  f("SUM", "수학/삼각", "number1, [number2], ...", "인수들의 합계를 구합니다."),
  f("SUMIF", "수학/삼각", "range, criteria, [sum_range]", "조건에 맞는 칸들의 합계를 구합니다."),
  f("SUMIFS", "수학/삼각", "sum_range, criteria_range1, criteria1, ...", "여러 조건을 모두 만족하는 칸들의 합계를 구합니다."),
  f("SUMPRODUCT", "수학/삼각", "array1, [array2], ...", "배열의 같은 자리끼리 곱한 값들의 합계를 구합니다."),
  f("PRODUCT", "수학/삼각", "number1, [number2], ...", "인수들을 모두 곱합니다."),
  f("ROUND", "수학/삼각", "number, num_digits", "지정한 자릿수로 반올림합니다."),
  f("ROUNDUP", "수학/삼각", "number, num_digits", "지정한 자릿수로 올림합니다."),
  f("ROUNDDOWN", "수학/삼각", "number, num_digits", "지정한 자릿수로 내림합니다."),
  f("TRUNC", "수학/삼각", "number, [num_digits]", "소수 부분을 버립니다."),
  f("INT", "수학/삼각", "number", "가장 가까운 작은 정수로 내립니다."),
  f("ABS", "수학/삼각", "number", "절댓값을 구합니다."),
  f("MOD", "수학/삼각", "number, divisor", "나눗셈의 나머지를 구합니다."),
  f("POWER", "수학/삼각", "number, power", "거듭제곱을 구합니다."),
  f("SQRT", "수학/삼각", "number", "양의 제곱근을 구합니다."),
  f("EXP", "수학/삼각", "number", "e의 거듭제곱을 구합니다."),
  f("LN", "수학/삼각", "number", "자연로그를 구합니다."),
  f("LOG", "수학/삼각", "number, [base]", "지정한 밑의 로그를 구합니다."),
  f("LOG10", "수학/삼각", "number", "밑이 10인 로그를 구합니다."),
  f("PI", "수학/삼각", "", "원주율 값을 돌려줍니다."),
  f("SIGN", "수학/삼각", "number", "부호(1, 0, -1)를 돌려줍니다."),
  f("CEILING", "수학/삼각", "number, significance", "지정한 배수로 올림합니다."),
  f("FLOOR", "수학/삼각", "number, significance", "지정한 배수로 내림합니다."),
  f("EVEN", "수학/삼각", "number", "가장 가까운 짝수로 올림합니다."),
  f("ODD", "수학/삼각", "number", "가장 가까운 홀수로 올림합니다."),
  f("FACT", "수학/삼각", "number", "계승(팩토리얼)을 구합니다."),
  f("RAND", "수학/삼각", "", "0과 1 사이의 난수를 돌려줍니다."),
  f("RANDBETWEEN", "수학/삼각", "bottom, top", "두 수 사이의 정수 난수를 돌려줍니다."),
  f("SUBTOTAL", "수학/삼각", "function_num, ref1, ...", "목록의 부분합을 구합니다 (9=합계, 1=평균, 2=개수 …)."),
  // 통계
  f("AVERAGE", "통계", "number1, [number2], ...", "인수들의 평균을 구합니다."),
  f("AVERAGEA", "통계", "value1, [value2], ...", "글 · 논리값을 포함한 평균을 구합니다."),
  f("AVERAGEIF", "통계", "range, criteria, [average_range]", "조건에 맞는 칸들의 평균을 구합니다."),
  f("AVERAGEIFS", "통계", "average_range, criteria_range1, criteria1, ...", "여러 조건을 만족하는 칸들의 평균을 구합니다."),
  f("COUNT", "통계", "value1, [value2], ...", "숫자가 든 칸의 개수를 셉니다."),
  f("COUNTA", "통계", "value1, [value2], ...", "비어 있지 않은 칸의 개수를 셉니다."),
  f("COUNTBLANK", "통계", "range", "빈 칸의 개수를 셉니다."),
  f("COUNTIF", "통계", "range, criteria", "조건에 맞는 칸의 개수를 셉니다."),
  f("COUNTIFS", "통계", "criteria_range1, criteria1, ...", "여러 조건을 만족하는 칸의 개수를 셉니다."),
  f("MAX", "통계", "number1, [number2], ...", "가장 큰 값을 구합니다."),
  f("MIN", "통계", "number1, [number2], ...", "가장 작은 값을 구합니다."),
  f("MAXIFS", "통계", "max_range, criteria_range1, criteria1, ...", "조건을 만족하는 칸 중 가장 큰 값을 구합니다."),
  f("MINIFS", "통계", "min_range, criteria_range1, criteria1, ...", "조건을 만족하는 칸 중 가장 작은 값을 구합니다."),
  f("MEDIAN", "통계", "number1, [number2], ...", "중간값을 구합니다."),
  f("LARGE", "통계", "array, k", "k번째로 큰 값을 구합니다."),
  f("SMALL", "통계", "array, k", "k번째로 작은 값을 구합니다."),
  f("RANK", "통계", "number, ref, [order]", "목록에서 순위를 구합니다."),
  f("RANK.EQ", "통계", "number, ref, [order]", "목록에서 순위를 구합니다 (같은 값은 같은 순위)."),
  f("STDEV", "통계", "number1, [number2], ...", "표본의 표준 편차를 구합니다."),
  f("STDEV.S", "통계", "number1, [number2], ...", "표본의 표준 편차를 구합니다."),
  f("STDEV.P", "통계", "number1, [number2], ...", "모집단의 표준 편차를 구합니다."),
  f("VAR", "통계", "number1, [number2], ...", "표본의 분산을 구합니다."),
  f("VAR.S", "통계", "number1, [number2], ...", "표본의 분산을 구합니다."),
  f("VAR.P", "통계", "number1, [number2], ...", "모집단의 분산을 구합니다."),
  // 논리
  f("IF", "논리", "logical_test, [value_if_true], [value_if_false]", "조건이 참이면 한 값, 거짓이면 다른 값을 돌려줍니다."),
  f("IFS", "논리", "logical_test1, value_if_true1, ...", "처음으로 참인 조건의 값을 돌려줍니다."),
  f("IFERROR", "논리", "value, value_if_error", "오류이면 지정한 값을, 아니면 그 값을 돌려줍니다."),
  f("IFNA", "논리", "value, value_if_na", "#N/A 오류이면 지정한 값을 돌려줍니다."),
  f("AND", "논리", "logical1, [logical2], ...", "모든 인수가 참이면 TRUE를 돌려줍니다."),
  f("OR", "논리", "logical1, [logical2], ...", "하나라도 참이면 TRUE를 돌려줍니다."),
  f("NOT", "논리", "logical", "참 · 거짓을 뒤집습니다."),
  f("XOR", "논리", "logical1, [logical2], ...", "참인 인수가 홀수 개이면 TRUE를 돌려줍니다."),
  f("SWITCH", "논리", "expression, value1, result1, ..., [default]", "값에 맞는 결과를 돌려줍니다."),
  f("CHOOSE", "논리", "index_num, value1, [value2], ...", "번호에 해당하는 값을 고릅니다."),
  f("TRUE", "논리", "", "논리값 TRUE를 돌려줍니다."),
  f("FALSE", "논리", "", "논리값 FALSE를 돌려줍니다."),
  // 텍스트
  f("CONCATENATE", "텍스트", "text1, [text2], ...", "여러 글을 하나로 잇습니다."),
  f("CONCAT", "텍스트", "text1, [text2], ...", "여러 글 · 범위를 하나로 잇습니다."),
  f("TEXTJOIN", "텍스트", "delimiter, ignore_empty, text1, ...", "구분 기호를 넣어 글들을 잇습니다."),
  f("LEFT", "텍스트", "text, [num_chars]", "글의 왼쪽에서 글자들을 꺼냅니다."),
  f("RIGHT", "텍스트", "text, [num_chars]", "글의 오른쪽에서 글자들을 꺼냅니다."),
  f("MID", "텍스트", "text, start_num, num_chars", "글의 가운데에서 글자들을 꺼냅니다."),
  f("LEN", "텍스트", "text", "글자 수를 셉니다."),
  f("UPPER", "텍스트", "text", "영문을 대문자로 바꿉니다."),
  f("LOWER", "텍스트", "text", "영문을 소문자로 바꿉니다."),
  f("PROPER", "텍스트", "text", "영단어 첫 글자를 대문자로 바꿉니다."),
  f("TRIM", "텍스트", "text", "앞뒤 빈칸과 겹친 빈칸을 지웁니다."),
  f("SUBSTITUTE", "텍스트", "text, old_text, new_text, [instance_num]", "글 안의 글을 다른 글로 바꿉니다."),
  f("REPLACE", "텍스트", "old_text, start_num, num_chars, new_text", "위치를 정해 글을 바꿉니다."),
  f("FIND", "텍스트", "find_text, within_text, [start_num]", "글의 위치를 찾습니다 (대소문자 구분)."),
  f("SEARCH", "텍스트", "find_text, within_text, [start_num]", "글의 위치를 찾습니다 (대소문자 무시, * ? 사용)."),
  f("REPT", "텍스트", "text, number_times", "글을 여러 번 되풀이합니다."),
  f("TEXT", "텍스트", "value, format_text", "값을 표시 형식대로 글로 바꿉니다."),
  f("VALUE", "텍스트", "text", "숫자로 된 글을 숫자로 바꿉니다."),
  f("FIXED", "텍스트", "number, [decimals], [no_commas]", "소수 자릿수를 정해 글로 바꿉니다."),
  f("EXACT", "텍스트", "text1, text2", "두 글이 똑같은지 비교합니다."),
  f("CHAR", "텍스트", "number", "코드 번호의 글자를 돌려줍니다."),
  f("CODE", "텍스트", "text", "첫 글자의 코드 번호를 돌려줍니다."),
  f("T", "텍스트", "value", "글이면 그 글을, 아니면 빈 글을 돌려줍니다."),
  // 날짜/시간
  f("TODAY", "날짜/시간", "", "오늘 날짜를 돌려줍니다."),
  f("NOW", "날짜/시간", "", "지금 날짜와 시간을 돌려줍니다."),
  f("DATE", "날짜/시간", "year, month, day", "년 · 월 · 일로 날짜를 만듭니다."),
  f("TIME", "날짜/시간", "hour, minute, second", "시 · 분 · 초로 시간을 만듭니다."),
  f("YEAR", "날짜/시간", "serial_number", "날짜의 연도를 돌려줍니다."),
  f("MONTH", "날짜/시간", "serial_number", "날짜의 월을 돌려줍니다."),
  f("DAY", "날짜/시간", "serial_number", "날짜의 일을 돌려줍니다."),
  f("HOUR", "날짜/시간", "serial_number", "시간의 시를 돌려줍니다."),
  f("MINUTE", "날짜/시간", "serial_number", "시간의 분을 돌려줍니다."),
  f("SECOND", "날짜/시간", "serial_number", "시간의 초를 돌려줍니다."),
  f("WEEKDAY", "날짜/시간", "serial_number, [return_type]", "요일 번호를 돌려줍니다 (1=일요일)."),
  f("EDATE", "날짜/시간", "start_date, months", "몇 달 전 · 후의 날짜를 구합니다."),
  f("EOMONTH", "날짜/시간", "start_date, months", "몇 달 전 · 후 달의 마지막 날을 구합니다."),
  f("DATEDIF", "날짜/시간", "start_date, end_date, unit", "두 날짜 사이의 기간을 구합니다 (\"Y\", \"M\", \"D\" …)."),
  f("DAYS", "날짜/시간", "end_date, start_date", "두 날짜 사이의 날 수를 구합니다."),
  f("NETWORKDAYS", "날짜/시간", "start_date, end_date, [holidays]", "두 날짜 사이의 평일 수를 구합니다."),
  f("DATEVALUE", "날짜/시간", "date_text", "날짜 글을 날짜 값으로 바꿉니다."),
  // 찾기/참조
  f("VLOOKUP", "찾기/참조", "lookup_value, table_array, col_index_num, [range_lookup]", "표의 첫 열에서 값을 찾아 같은 행의 다른 열 값을 돌려줍니다."),
  f("HLOOKUP", "찾기/참조", "lookup_value, table_array, row_index_num, [range_lookup]", "표의 첫 행에서 값을 찾아 같은 열의 다른 행 값을 돌려줍니다."),
  f("XLOOKUP", "찾기/참조", "lookup_value, lookup_array, return_array, [if_not_found]", "범위에서 값을 찾아 다른 범위의 같은 자리 값을 돌려줍니다."),
  f("LOOKUP", "찾기/참조", "lookup_value, lookup_vector, [result_vector]", "범위에서 값을 찾습니다."),
  f("INDEX", "찾기/참조", "array, row_num, [column_num]", "표에서 행 · 열 번호의 값을 돌려줍니다."),
  f("MATCH", "찾기/참조", "lookup_value, lookup_array, [match_type]", "범위에서 값의 위치를 찾습니다 (0=정확히)."),
  f("OFFSET", "찾기/참조", "reference, rows, cols, [height], [width]", "기준에서 떨어진 범위를 돌려줍니다."),
  f("ROW", "찾기/참조", "[reference]", "행 번호를 돌려줍니다."),
  f("COLUMN", "찾기/참조", "[reference]", "열 번호를 돌려줍니다."),
  f("ROWS", "찾기/참조", "array", "범위의 행 수를 돌려줍니다."),
  f("COLUMNS", "찾기/참조", "array", "범위의 열 수를 돌려줍니다."),
  // 정보
  f("ISBLANK", "정보", "value", "빈 칸이면 TRUE를 돌려줍니다."),
  f("ISNUMBER", "정보", "value", "숫자이면 TRUE를 돌려줍니다."),
  f("ISTEXT", "정보", "value", "글이면 TRUE를 돌려줍니다."),
  f("ISNONTEXT", "정보", "value", "글이 아니면 TRUE를 돌려줍니다."),
  f("ISLOGICAL", "정보", "value", "논리값이면 TRUE를 돌려줍니다."),
  f("ISERROR", "정보", "value", "오류이면 TRUE를 돌려줍니다."),
  f("ISERR", "정보", "value", "#N/A가 아닌 오류이면 TRUE를 돌려줍니다."),
  f("ISNA", "정보", "value", "#N/A 오류이면 TRUE를 돌려줍니다."),
  f("ISEVEN", "정보", "number", "짝수이면 TRUE를 돌려줍니다."),
  f("ISODD", "정보", "number", "홀수이면 TRUE를 돌려줍니다."),
  f("NA", "정보", "", "#N/A 오류 값을 돌려줍니다."),
  f("N", "정보", "value", "값을 숫자로 바꿉니다."),
  // 재무
  f("PMT", "재무", "rate, nper, pv, [fv], [type]", "대출 상환액(매 기간 납입액)을 구합니다."),
];

export const CATEGORIES: Category[] = ["수학/삼각", "통계", "논리", "텍스트", "날짜/시간", "찾기/참조", "정보", "재무"];

const byName = new Map(CATALOG.map((x) => [x.name, x]));

export function functionInfo(name: string): FunctionInfo | undefined {
  return byName.get(name.toUpperCase());
}

export function syntaxOf(fn: FunctionInfo): string {
  return `${fn.name}(${fn.args.join(", ")})`;
}

/** 이름이 prefix로 시작하는 함수들 (자동 완성) */
export function suggest(prefix: string, limit = 10): FunctionInfo[] {
  const p = prefix.toUpperCase();
  if (!p) return [];
  return CATALOG.filter((x) => x.name.startsWith(p)).slice(0, limit);
}

/**
 * 커서 앞 수식 글에서 지금 치고 있는 함수 이름 조각과, 커서가 들어 있는 함수 · 몇 번째 인수인지.
 */
export function formulaContext(text: string): { typing: string | null; typingStart: number; inside: { name: string; arg: number } | null } {
  if (!text.startsWith("=")) return { typing: null, typingStart: 0, inside: null };
  // 따옴표 글 안은 건너뛰며 괄호 깊이를 센다
  const stack: { name: string; arg: number }[] = [];
  let inString = false;
  let word = "";
  let wordStart = 0;
  for (let i = 1; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      inString = !inString;
      word = "";
      continue;
    }
    if (inString) continue;
    if (/[A-Za-z0-9_.]/.test(ch)) {
      if (!word) wordStart = i;
      word += ch;
      continue;
    }
    if (ch === "(") {
      stack.push({ name: word.toUpperCase(), arg: 0 });
    } else if (ch === ")") {
      stack.pop();
    } else if (ch === "," && stack.length) {
      stack[stack.length - 1].arg++;
    }
    word = "";
  }
  // 숫자 · 셀 주소처럼 보이는 조각은 함수 이름이 아니다
  const typing = !inString && word && /^[A-Za-z]/.test(word) && !/^[A-Za-z]{1,3}\d+$/.test(word) ? word : null;
  return { typing, typingStart: typing ? wordStart : text.length, inside: stack.length ? stack[stack.length - 1] : null };
}

/**
 * F4: 커서가 있는(또는 바로 앞) 셀 참조의 $를 Excel 차례로 바꾼다.
 * A1 → $A$1 → A$1 → $A1 → A1. 범위(A1:B2)는 두 끝을 함께 바꾼다. 바꿀 참조가 없으면 null.
 */
export function toggleAbsolute(text: string, start: number, end = start): { text: string; start: number; end: number } | null {
  if (!text.startsWith("=")) return null;
  // 따옴표 글 안은 건너뛴다
  const quoted: [number, number][] = [];
  for (let i = 0, q = -1; i < text.length; i++) {
    if (text[i] !== '"') continue;
    if (q < 0) q = i;
    else {
      quoted.push([q, i]);
      q = -1;
    }
  }
  const re = /(?<![A-Za-z0-9_.$])(\$?[A-Za-z]{1,3}\$?\d{1,7})(?::(\$?[A-Za-z]{1,3}\$?\d{1,7}))?(?![A-Za-z0-9_(])/g;
  let pick: RegExpExecArray | null = null;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const a = m.index;
    const b = a + m[0].length;
    if (quoted.some(([qa, qb]) => a > qa && a < qb)) continue;
    // 고른 글이 참조와 겹치거나, 커서가 참조 끝 바로 뒤
    if ((a <= start && start <= b) || (a < end && start < b)) {
      pick = m;
      break;
    }
  }
  if (!pick) return null;
  const parse = (r: string) => {
    const m = /^(\$?)([A-Za-z]{1,3})(\$?)(\d+)$/.exec(r)!;
    return { absC: !!m[1], col: m[2], absR: !!m[3], row: m[4] };
  };
  const first = parse(pick[1]);
  // (열, 행): (×,×) → (○,○) → (×,○) → (○,×) → (×,×)
  const [absC, absR] = !first.absC && !first.absR ? [true, true] : first.absC && first.absR ? [false, true] : !first.absC && first.absR ? [true, false] : [false, false];
  const fmt = (r: string) => {
    const p = parse(r);
    return `${absC ? "$" : ""}${p.col}${absR ? "$" : ""}${p.row}`;
  };
  const next = fmt(pick[1]) + (pick[2] ? `:${fmt(pick[2])}` : "");
  const a = pick.index;
  return { text: text.slice(0, a) + next + text.slice(a + pick[0].length), start: a, end: a + next.length };
}
