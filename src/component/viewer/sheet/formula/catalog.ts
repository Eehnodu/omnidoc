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

// 더 넣은 함수들
CATALOG.push(
  f("MROUND", "수학/삼각", "number, multiple", "지정한 배수에 가장 가깝게 반올림합니다."),
  f("QUOTIENT", "수학/삼각", "numerator, denominator", "나눗셈 몫의 정수 부분을 구합니다."),
  f("GCD", "수학/삼각", "number1, [number2], ...", "최대 공약수를 구합니다."),
  f("LCM", "수학/삼각", "number1, [number2], ...", "최소 공배수를 구합니다."),
  f("COMBIN", "수학/삼각", "number, number_chosen", "조합의 수를 구합니다."),
  f("PERMUT", "통계", "number, number_chosen", "순열의 수를 구합니다."),
  f("SIN", "수학/삼각", "number", "사인 값을 구합니다 (라디안)."),
  f("COS", "수학/삼각", "number", "코사인 값을 구합니다 (라디안)."),
  f("TAN", "수학/삼각", "number", "탄젠트 값을 구합니다 (라디안)."),
  f("ASIN", "수학/삼각", "number", "아크사인 값을 구합니다."),
  f("ACOS", "수학/삼각", "number", "아크코사인 값을 구합니다."),
  f("ATAN", "수학/삼각", "number", "아크탄젠트 값을 구합니다."),
  f("ATAN2", "수학/삼각", "x_num, y_num", "x, y 좌표의 아크탄젠트 값을 구합니다."),
  f("RADIANS", "수학/삼각", "angle", "도를 라디안으로 바꿉니다."),
  f("DEGREES", "수학/삼각", "angle", "라디안을 도로 바꿉니다."),
  f("SUMSQ", "수학/삼각", "number1, [number2], ...", "인수들의 제곱의 합을 구합니다."),
  f("ROMAN", "수학/삼각", "number, [form]", "아라비아 숫자를 로마 숫자로 바꿉니다."),
  f("ARABIC", "수학/삼각", "text", "로마 숫자를 아라비아 숫자로 바꿉니다."),
  f("BASE", "수학/삼각", "number, radix, [min_length]", "숫자를 지정한 진법의 글로 바꿉니다."),
  f("DECIMAL", "수학/삼각", "text, radix", "진법 글을 10진수로 바꿉니다."),
  f("CEILING.MATH", "수학/삼각", "number, [significance], [mode]", "지정한 배수로 올림합니다."),
  f("FLOOR.MATH", "수학/삼각", "number, [significance], [mode]", "지정한 배수로 내림합니다."),
  f("MMULT", "수학/삼각", "array1, array2", "두 배열의 행렬 곱을 구합니다."),
  f("AGGREGATE", "수학/삼각", "function_num, options, ref1, [k]", "오류 값을 건너뛰고 합계 · 평균 등 집계를 구합니다."),
  f("SEQUENCE", "수학/삼각", "rows, [columns], [start], [step]", "차례로 늘어나는 숫자 배열을 만듭니다 (넘침)."),
  f("RANDARRAY", "수학/삼각", "[rows], [columns], [min], [max], [whole_number]", "난수 배열을 만듭니다 (넘침)."),
  f("MODE", "통계", "number1, [number2], ...", "가장 자주 나오는 값을 구합니다."),
  f("MODE.SNGL", "통계", "number1, [number2], ...", "가장 자주 나오는 값을 구합니다."),
  f("PERCENTILE", "통계", "array, k", "k번째 백분위수를 구합니다."),
  f("PERCENTILE.INC", "통계", "array, k", "k번째 백분위수를 구합니다 (0~1 포함)."),
  f("PERCENTILE.EXC", "통계", "array, k", "k번째 백분위수를 구합니다 (0~1 제외)."),
  f("QUARTILE", "통계", "array, quart", "사분위수를 구합니다."),
  f("QUARTILE.INC", "통계", "array, quart", "사분위수를 구합니다 (0~4)."),
  f("QUARTILE.EXC", "통계", "array, quart", "사분위수를 구합니다 (1~3)."),
  f("PERCENTRANK", "통계", "array, x, [significance]", "값의 백분율 순위를 구합니다."),
  f("RANK.AVG", "통계", "number, ref, [order]", "순위를 구하고 같은 값은 평균 순위를 줍니다."),
  f("GEOMEAN", "통계", "number1, [number2], ...", "기하 평균을 구합니다."),
  f("HARMEAN", "통계", "number1, [number2], ...", "조화 평균을 구합니다."),
  f("AVEDEV", "통계", "number1, [number2], ...", "평균 절대 편차를 구합니다."),
  f("DEVSQ", "통계", "number1, [number2], ...", "편차 제곱의 합을 구합니다."),
  f("TRIMMEAN", "통계", "array, percent", "양 끝 일부를 뺀 평균을 구합니다."),
  f("MAXA", "통계", "value1, [value2], ...", "글 · 논리값을 포함한 최댓값을 구합니다."),
  f("MINA", "통계", "value1, [value2], ...", "글 · 논리값을 포함한 최솟값을 구합니다."),
  f("CORREL", "통계", "array1, array2", "두 범위의 상관 계수를 구합니다."),
  f("COVARIANCE.P", "통계", "array1, array2", "모집단 공분산을 구합니다."),
  f("COVARIANCE.S", "통계", "array1, array2", "표본 공분산을 구합니다."),
  f("SLOPE", "통계", "known_y's, known_x's", "선형 회귀선의 기울기를 구합니다."),
  f("INTERCEPT", "통계", "known_y's, known_x's", "선형 회귀선의 y 절편을 구합니다."),
  f("RSQ", "통계", "known_y's, known_x's", "결정 계수(R²)를 구합니다."),
  f("FORECAST.LINEAR", "통계", "x, known_y's, known_x's", "선형 추세로 값을 예측합니다."),
  f("FORECAST", "통계", "x, known_y's, known_x's", "선형 추세로 값을 예측합니다."),
  f("FORECAST.ETS", "통계", "target_date, values, timeline, [seasonality], [data_completion], [aggregation]", "지수 평활(AAA) 알고리즘으로 미래 값을 예측합니다."),
  f("FORECAST.ETS.CONFINT", "통계", "target_date, values, timeline, [confidence_level], [seasonality], [data_completion], [aggregation]", "예측 값의 신뢰 구간(반폭)을 돌려줍니다."),
  f("FORECAST.ETS.SEASONALITY", "통계", "values, timeline, [data_completion], [aggregation]", "시계열에서 찾은 계절 패턴의 길이를 돌려줍니다."),
  f("FORECAST.ETS.STAT", "통계", "values, timeline, statistic_type, [seasonality], [data_completion], [aggregation]", "지수 평활 예측의 통계 값(알파 · 베타 · 감마 · MASE · SMAPE · MAE · RMSE · 간격)을 돌려줍니다."),
  f("STANDARDIZE", "통계", "x, mean, standard_dev", "정규화한 값을 구합니다."),
  f("NORM.DIST", "통계", "x, mean, standard_dev, cumulative", "정규 분포 값을 구합니다."),
  f("NORM.S.DIST", "통계", "z, cumulative", "표준 정규 분포 값을 구합니다."),
  f("NORM.INV", "통계", "probability, mean, standard_dev", "정규 누적 분포의 역함수 값을 구합니다."),
  f("NORM.S.INV", "통계", "probability", "표준 정규 누적 분포의 역함수 값을 구합니다."),
  f("CONFIDENCE.NORM", "통계", "alpha, standard_dev, size", "모집단 평균의 신뢰 구간을 구합니다."),
  f("FREQUENCY", "통계", "data_array, bins_array", "구간별 빈도 수를 배열로 구합니다 (넘침)."),
  f("TEXTBEFORE", "텍스트", "text, delimiter, [instance_num], [match_mode], [match_end], [if_not_found]", "구분 기호 앞의 글을 돌려줍니다."),
  f("TEXTAFTER", "텍스트", "text, delimiter, [instance_num], [match_mode], [match_end], [if_not_found]", "구분 기호 뒤의 글을 돌려줍니다."),
  f("TEXTSPLIT", "텍스트", "text, col_delimiter, [row_delimiter], [ignore_empty]", "글을 구분 기호로 나눠 배열로 돌려줍니다 (넘침)."),
  f("UNICHAR", "텍스트", "number", "유니코드 번호의 글자를 돌려줍니다."),
  f("UNICODE", "텍스트", "text", "첫 글자의 유니코드 번호를 돌려줍니다."),
  f("CLEAN", "텍스트", "text", "인쇄할 수 없는 글자를 지웁니다."),
  f("NUMBERVALUE", "텍스트", "text, [decimal_separator], [group_separator]", "글을 숫자로 바꿉니다."),
  f("DOLLAR", "텍스트", "number, [decimals]", "숫자를 통화 형식의 글로 바꿉니다."),
  f("LENB", "텍스트", "text", "글의 바이트 수를 구합니다 (한글은 2)."),
  f("WEEKNUM", "날짜/시간", "serial_number, [return_type]", "한 해의 몇째 주인지 구합니다."),
  f("ISOWEEKNUM", "날짜/시간", "date", "ISO 주 번호를 구합니다."),
  f("WORKDAY", "날짜/시간", "start_date, days, [holidays]", "주말 · 휴일을 뺀 며칠 뒤 날짜를 구합니다."),
  f("WORKDAY.INTL", "날짜/시간", "start_date, days, [weekend], [holidays]", "주말을 정해 며칠 뒤 근무일을 구합니다."),
  f("NETWORKDAYS.INTL", "날짜/시간", "start_date, end_date, [weekend], [holidays]", "주말을 정해 근무일 수를 구합니다."),
  f("YEARFRAC", "날짜/시간", "start_date, end_date, [basis]", "두 날짜 사이를 1년의 비율로 구합니다."),
  f("DAYS360", "날짜/시간", "start_date, end_date, [method]", "1년을 360일로 두고 날짜 차이를 구합니다."),
  f("TIMEVALUE", "날짜/시간", "time_text", "시간 글을 일련번호로 바꿉니다."),
  f("INDIRECT", "찾기/참조", "ref_text, [a1]", "글로 쓴 주소가 가리키는 값을 돌려줍니다."),
  f("ADDRESS", "찾기/참조", "row_num, column_num, [abs_num], [a1], [sheet_text]", "행 · 열 번호로 셀 주소 글을 만듭니다."),
  f("XMATCH", "찾기/참조", "lookup_value, lookup_array, [match_mode], [search_mode]", "배열에서 값의 위치를 찾습니다."),
  f("TRANSPOSE", "찾기/참조", "array", "행과 열을 바꿉니다 (넘침)."),
  f("HYPERLINK", "찾기/참조", "link_location, [friendly_name]", "하이퍼링크를 만듭니다."),
  f("FILTER", "찾기/참조", "array, include, [if_empty]", "조건에 맞는 행만 걸러 냅니다 (넘침)."),
  f("UNIQUE", "찾기/참조", "array, [by_col], [exactly_once]", "고유한 값만 돌려줍니다 (넘침)."),
  f("SORT", "찾기/참조", "array, [sort_index], [sort_order], [by_col]", "범위를 정렬해 돌려줍니다 (넘침)."),
  f("SORTBY", "찾기/참조", "array, by_array1, [sort_order1], ...", "다른 범위 기준으로 정렬해 돌려줍니다 (넘침)."),
  f("CHOOSECOLS", "찾기/참조", "array, col_num1, [col_num2], ...", "지정한 열만 돌려줍니다 (넘침)."),
  f("CHOOSEROWS", "찾기/참조", "array, row_num1, [row_num2], ...", "지정한 행만 돌려줍니다 (넘침)."),
  f("TAKE", "찾기/참조", "array, rows, [columns]", "앞(뒤)에서 지정한 수만큼 행 · 열을 돌려줍니다 (넘침)."),
  f("DROP", "찾기/참조", "array, rows, [columns]", "앞(뒤)에서 지정한 수만큼 행 · 열을 뺍니다 (넘침)."),
  f("VSTACK", "찾기/참조", "array1, [array2], ...", "배열을 세로로 쌓습니다 (넘침)."),
  f("HSTACK", "찾기/참조", "array1, [array2], ...", "배열을 가로로 붙입니다 (넘침)."),
  f("TOCOL", "찾기/참조", "array, [ignore], [scan_by_column]", "배열을 한 열로 바꿉니다 (넘침)."),
  f("TOROW", "찾기/참조", "array, [ignore], [scan_by_column]", "배열을 한 행으로 바꿉니다 (넘침)."),
  f("LET", "논리", "name1, name_value1, ..., calculation", "계산 결과에 이름을 붙여 수식 안에서 씁니다."),
  f("TYPE", "정보", "value", "값의 종류 번호를 돌려줍니다."),
  f("ERROR.TYPE", "정보", "error_val", "오류 종류 번호를 돌려줍니다."),
  f("SHEET", "정보", "[value]", "시트 번호를 돌려줍니다."),
  f("ISREF", "정보", "value", "참조인지 확인합니다."),
  f("FV", "재무", "rate, nper, pmt, [pv], [type]", "투자의 미래 가치를 구합니다."),
  f("PV", "재무", "rate, nper, pmt, [fv], [type]", "투자의 현재 가치를 구합니다."),
  f("NPER", "재무", "rate, pmt, pv, [fv], [type]", "납입 횟수를 구합니다."),
  f("RATE", "재무", "nper, pmt, pv, [fv], [type], [guess]", "기간별 이자율을 구합니다."),
  f("NPV", "재무", "rate, value1, [value2], ...", "순현재가치를 구합니다."),
  f("IRR", "재무", "values, [guess]", "내부 수익률을 구합니다."),
  f("XNPV", "재무", "rate, values, dates", "날짜별 현금 흐름의 순현재가치를 구합니다."),
  f("XIRR", "재무", "values, dates, [guess]", "날짜별 현금 흐름의 내부 수익률을 구합니다."),
  f("IPMT", "재무", "rate, per, nper, pv, [fv], [type]", "기간별 이자 상환액을 구합니다."),
  f("PPMT", "재무", "rate, per, nper, pv, [fv], [type]", "기간별 원금 상환액을 구합니다."),
  f("CUMIPMT", "재무", "rate, nper, pv, start_period, end_period, type", "기간 사이 누적 이자를 구합니다."),
  f("CUMPRINC", "재무", "rate, nper, pv, start_period, end_period, type", "기간 사이 누적 원금을 구합니다."),
  f("SLN", "재무", "cost, salvage, life", "정액법 감가상각액을 구합니다."),
  f("SYD", "재무", "cost, salvage, life, per", "연수합계법 감가상각액을 구합니다."),
  f("DDB", "재무", "cost, salvage, life, period, [factor]", "이중 체감법 감가상각액을 구합니다."),
  f("DB", "재무", "cost, salvage, life, period, [month]", "정률법 감가상각액을 구합니다."),
  f("EFFECT", "재무", "nominal_rate, npery", "실질 연이율을 구합니다."),
  f("NOMINAL", "재무", "effect_rate, npery", "명목 연이율을 구합니다."),
);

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
