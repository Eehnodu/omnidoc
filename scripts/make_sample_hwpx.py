"""test_file/sample.hwpx 를 만든다.

한컴오피스 없이 OWPML(KS X 6101) 구조를 직접 써서 만든 테스트용 문서다.
실제 한글 2022 이상이 저장한 파일의 구조(네임스페이스, hp:switch 여백 등)를 따랐다.

    python scripts/make_sample_hwpx.py
"""

import struct
import sys
import zipfile
import zlib
from pathlib import Path
from xml.sax.saxutils import escape

OUT = Path(__file__).resolve().parent.parent / "test_file" / "sample.hwpx"

NS = (
    'xmlns:ha="http://www.hancom.co.kr/hwpml/2011/app" '
    'xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" '
    'xmlns:hp10="http://www.hancom.co.kr/hwpml/2016/paragraph" '
    'xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" '
    'xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core" '
    'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" '
    'xmlns:hhs="http://www.hancom.co.kr/hwpml/2011/history" '
    'xmlns:hm="http://www.hancom.co.kr/hwpml/2011/master-page" '
    'xmlns:hpf="http://www.hancom.co.kr/schema/2011/hpf" '
    'xmlns:dc="http://purl.org/dc/elements/1.1/" '
    'xmlns:opf="http://www.idpf.org/2007/opf/" '
    'xmlns:hwpunitchar="http://www.hancom.co.kr/hwpml/2016/HwpUnitChar"'
)
XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>'
LANGS = ["HANGUL", "LATIN", "HANJA", "JAPANESE", "OTHER", "SYMBOL", "USER"]
LANG_KEYS = ["hangul", "latin", "hanja", "japanese", "other", "symbol", "user"]


# ───────── 그림: 외부 라이브러리 없이 PNG 하나 만들기 ─────────

def make_png(width: int, height: int) -> bytes:
    """왼쪽 위 파랑 → 오른쪽 아래 초록 그러데이션."""
    rows = bytearray()
    for y in range(height):
        rows.append(0)  # filter: none
        for x in range(width):
            t = (x / width + y / height) / 2
            rows += bytes((int(76 * (1 - t) + 30 * t), int(110 * (1 - t) + 160 * t), int(245 * (1 - t) + 90 * t)))

    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(bytes(rows), 9)) + chunk(b"IEND", b"")


# ───────── header.xml ─────────

def fontfaces() -> str:
    fonts = '<hh:font id="0" face="함초롬바탕" type="TTF" isEmbedded="0"/><hh:font id="1" face="함초롬돋움" type="TTF" isEmbedded="0"/>'
    faces = "".join(f'<hh:fontface lang="{lang}" fontCnt="2">{fonts}</hh:fontface>' for lang in LANGS)
    return f'<hh:fontfaces itemCnt="{len(LANGS)}">{faces}</hh:fontfaces>'


def border_fill(id_: int, line: str, fill: str = "none") -> str:
    side = lambda name: f'<hh:{name} type="{line}" width="0.12 mm" color="#000000"/>'
    return (
        f'<hh:borderFill id="{id_}" threeD="0" shadow="0" centerLine="NONE" breakCellSeparateLine="0">'
        '<hh:slash type="NONE" Crooked="0" isCounter="0"/><hh:backSlash type="NONE" Crooked="0" isCounter="0"/>'
        + side("leftBorder") + side("rightBorder") + side("topBorder") + side("bottomBorder")
        + '<hh:diagonal type="SOLID" width="0.1 mm" color="#000000"/>'
        f'<hc:fillBrush><hc:winBrush faceColor="{fill}" hatchColor="#999999" alpha="0"/></hc:fillBrush>'
        "</hh:borderFill>"
    )


def char_pr(id_: int, height: int = 1000, color: str = "#000000", font: int = 0, extra: str = "", underline: str = "NONE") -> str:
    per_lang = lambda value: " ".join(f'{k}="{value}"' for k in LANG_KEYS)
    return (
        f'<hh:charPr id="{id_}" height="{height}" textColor="{color}" shadeColor="none" useFontSpace="0" '
        'useKerning="0" symMark="NONE" borderFillIDRef="2">'
        f"<hh:fontRef {per_lang(font)}/><hh:ratio {per_lang(100)}/><hh:spacing {per_lang(0)}/>"
        f"<hh:relSz {per_lang(100)}/><hh:offset {per_lang(0)}/>"
        f'{extra}<hh:underline type="{underline}" shape="SOLID" color="#000000"/>'
        '<hh:strikeout shape="NONE" color="#000000"/><hh:outline type="NONE"/>'
        '<hh:shadow type="NONE" color="#C0C0C0" offsetX="10" offsetY="10"/></hh:charPr>'
    )


def para_pr(id_: int, align: str = "JUSTIFY", left: int = 0, intent: int = 0, prev: int = 0, next_: int = 0,
            heading: str = '<hh:heading type="NONE" idRef="0" level="0"/>') -> str:
    def margin(scale: int) -> str:
        v = lambda n: f'value="{n * scale}" unit="HWPUNIT"'
        return (
            f'<hh:margin><hc:intent {v(intent)}/><hc:left {v(left)}/><hc:right {v(0)}/>'
            f'<hc:prev {v(prev)}/><hc:next {v(next_)}/></hh:margin>'
            '<hh:lineSpacing type="PERCENT" value="160" unit="HWPUNIT"/>'
        )

    # 실제 한글 파일처럼 신 단위(hp:case)와 값이 두 배인 구 단위(hp:default)를 같이 쓴다
    return (
        f'<hh:paraPr id="{id_}" tabPrIDRef="0" condense="0" fontLineHeight="0" snapToGrid="1" '
        'suppressLineNumbers="0" checked="0">'
        f'<hh:align horizontal="{align}" vertical="BASELINE"/>{heading}'
        '<hh:breakSetting breakLatinWord="KEEP_WORD" breakNonLatinWord="KEEP_WORD" widowOrphan="0" '
        'keepWithNext="0" keepLines="0" pageBreakBefore="0" lineWrap="BREAK"/>'
        '<hh:autoSpacing eAsianEng="0" eAsianNum="0"/>'
        '<hp:switch><hp:case hp:required-namespace="http://www.hancom.co.kr/hwpml/2016/HwpUnitChar">'
        f"{margin(1)}</hp:case><hp:default>{margin(2)}</hp:default></hp:switch>"
        '<hh:border borderFillIDRef="2" offsetLeft="0" offsetRight="0" offsetTop="0" offsetBottom="0" '
        'connect="0" ignoreMargin="0"/></hh:paraPr>'
    )


CHAR = dict(normal=0, title=1, bold=2, italic=3, underline=4, red=5, heading=6, cell_head=7, big=8)
PARA = dict(body=0, center=1, right=2, bullet=3, heading=4, outline1=5, outline2=6)

# 한글 기본 개요 번호: 1. 가. 1) 가) (1) (가) ①
OUTLINE_LEVELS = [
    ("^1.", "DIGIT"), ("^2.", "HANGUL_SYLLABLE"), ("^3)", "DIGIT"), ("^4)", "HANGUL_SYLLABLE"),
    ("(^5)", "DIGIT"), ("(^6)", "HANGUL_SYLLABLE"), ("^7", "CIRCLED_DIGIT"),
]


def numberings() -> str:
    heads = "".join(
        f'<hh:paraHead start="1" level="{i + 1}" align="LEFT" useInstWidth="0" autoIndent="1" widthAdjust="0" '
        f'textOffsetType="PERCENT" textOffset="50" numFormat="{fmt}" charPrIDRef="4294967295" checkable="0">{text}</hh:paraHead>'
        for i, (text, fmt) in enumerate(OUTLINE_LEVELS)
    )
    return f'<hh:numberings itemCnt="1"><hh:numbering id="1" start="0">{heads}</hh:numbering></hh:numberings>'


def header_xml() -> str:
    chars = [
        char_pr(0),
        char_pr(1, height=2000, font=1, extra="<hh:bold/>"),
        char_pr(2, extra="<hh:bold/>"),
        char_pr(3, extra="<hh:italic/>"),
        char_pr(4, underline="BOTTOM"),
        char_pr(5, color="#E03131"),
        char_pr(6, height=1400, font=1, extra="<hh:bold/>"),
        char_pr(7, font=1, extra="<hh:bold/>"),
        char_pr(8, height=1600),
    ]
    paras = [
        para_pr(0),
        para_pr(1, align="CENTER"),
        para_pr(2, align="RIGHT"),
        para_pr(3, left=2000, intent=-1000, heading='<hh:heading type="BULLET" idRef="1" level="0"/>'),
        para_pr(4, align="LEFT", prev=1200, next_=400),
        para_pr(5, align="LEFT", left=0, heading='<hh:heading type="OUTLINE" idRef="0" level="0"/>'),
        para_pr(6, align="LEFT", left=2000, heading='<hh:heading type="OUTLINE" idRef="0" level="1"/>'),
    ]
    return (
        f'{XML_HEAD}<hh:head {NS} version="1.5" secCnt="1">'
        '<hh:beginNum page="1" footnote="1" endnote="1" pic="1" tbl="1" equation="1"/>'
        "<hh:refList>"
        + fontfaces()
        + '<hh:borderFills itemCnt="4">'
        + border_fill(1, "NONE")
        + border_fill(2, "NONE")
        + border_fill(3, "SOLID")
        + border_fill(4, "SOLID", "#E6E9EF")
        + "</hh:borderFills>"
        + f'<hh:charProperties itemCnt="{len(chars)}">{"".join(chars)}</hh:charProperties>'
        + '<hh:tabProperties itemCnt="1"><hh:tabPr id="0" autoTabLeft="0" autoTabRight="0"/></hh:tabProperties>'
        + numberings()
        + '<hh:bullets itemCnt="1"><hh:bullet id="1" char="•" useImage="0">'
        '<hh:paraHead level="0" align="LEFT" useInstWidth="0" autoIndent="1" widthAdjust="0" textOffsetType="PERCENT" '
        'textOffset="50" numFormat="DIGIT" charPrIDRef="4294967295" checkable="0"/></hh:bullet></hh:bullets>'
        + f'<hh:paraProperties itemCnt="{len(paras)}">{"".join(paras)}</hh:paraProperties>'
        + '<hh:styles itemCnt="1"><hh:style id="0" type="PARA" name="바탕글" engName="Normal" paraPrIDRef="0" '
        'charPrIDRef="0" nextStyleIDRef="0" langID="1042" lockForm="0"/></hh:styles>'
        "</hh:refList>"
        '<hh:compatibleDocument targetProgram="HWP201X"><hh:layoutCompatibility/></hh:compatibleDocument>'
        '<hh:docOption><hh:linkinfo path="" pageInherit="0" footnoteInherit="0"/></hh:docOption>'
        '<hh:trackchageConfig flags="56"/></hh:head>'
    )


# ───────── section0.xml ─────────

def run(char: str, text: str) -> str:
    return f'<hp:run charPrIDRef="{CHAR[char]}"><hp:t>{escape(text)}</hp:t></hp:run>'


def para(para_: str, *runs: str, page_break: bool = False) -> str:
    body = "".join(runs) or f'<hp:run charPrIDRef="{CHAR["normal"]}"/>'
    return (
        f'<hp:p id="0" paraPrIDRef="{PARA[para_]}" styleIDRef="0" pageBreak="{int(page_break)}" '
        f'columnBreak="0" merged="0">{body}</hp:p>'
    )


SEC_PR = (
    '<hp:secPr id="" textDirection="HORIZONTAL" spaceColumns="1134" tabStop="8000" tabStopVal="4000" '
    'tabStopUnit="HWPUNIT" outlineShapeIDRef="1" memoShapeIDRef="0" textVerticalWidthHead="0" masterPageCnt="0">'
    '<hp:grid lineGrid="0" charGrid="0" wonggojiFormat="0"/>'
    '<hp:startNum pageStartsOn="BOTH" page="0" pic="0" tbl="0" equation="0"/>'
    '<hp:visibility hideFirstHeader="0" hideFirstFooter="0" hideFirstMasterPage="0" border="SHOW_ALL" '
    'fill="SHOW_ALL" hideFirstPageNum="0" hideFirstEmptyLine="0" showLineNumber="0"/>'
    '<hp:lineNumberShape restartType="0" countBy="0" distance="0" startNumber="0"/>'
    '<hp:pagePr landscape="WIDELY" width="59528" height="84186" gutterType="LEFT_ONLY">'
    '<hp:margin header="4252" footer="4252" gutter="0" left="8504" right="8504" top="5668" bottom="4252"/>'
    "</hp:pagePr></hp:secPr>"
)

TABLE_ROWS = [
    ["항목", "담당", "기한"],
    ["TXT · MD · CSV 뷰어", "이도윤", "10/24"],
    ["HWPX 열람", "김하늘", "11/07"],
    ["앱 아이콘", "박서연", "10/21"],
]
COL_WIDTHS = [21000, 10260, 10260]


def cell(row: int, col: int, text: str, col_span: int = 1) -> str:
    head = row == 0
    width = sum(COL_WIDTHS[col:col + col_span])
    return (
        f'<hp:tc name="" header="{int(head)}" hasMargin="0" protect="0" editable="0" dirty="0" '
        f'borderFillIDRef="{4 if head else 3}">'
        '<hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="CENTER" linkListIDRef="0" '
        'linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">'
        + para("center" if head or col > 0 else "body", run("cell_head" if head else "normal", text))
        + "</hp:subList>"
        f'<hp:cellAddr colAddr="{col}" rowAddr="{row}"/><hp:cellSpan colSpan="{col_span}" rowSpan="1"/>'
        f'<hp:cellSz width="{width}" height="2000"/><hp:cellMargin left="510" right="510" top="141" bottom="141"/>'
        "</hp:tc>"
    )


def table() -> str:
    rows = "".join(
        "<hp:tr>" + "".join(cell(r, c, text) for c, text in enumerate(cells)) + "</hp:tr>"
        for r, cells in enumerate(TABLE_ROWS)
    )
    # 마지막 줄: 세 칸을 하나로 병합
    rows += "<hp:tr>" + cell(len(TABLE_ROWS), 0, "병합된 셀 (세 칸)", col_span=3) + "</hp:tr>"
    width = sum(COL_WIDTHS)
    tbl = (
        f'<hp:tbl id="1" zOrder="0" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" '
        f'dropcapstyle="None" pageBreak="CELL" repeatHeader="1" rowCnt="{len(TABLE_ROWS) + 1}" colCnt="3" '
        'cellSpacing="0" borderFillIDRef="3" noAdjust="0">'
        f'<hp:sz width="{width}" widthRelTo="ABSOLUTE" height="10000" heightRelTo="ABSOLUTE" protect="0"/>'
        '<hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" '
        'vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>'
        '<hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:inMargin left="510" right="510" top="141" bottom="141"/>'
        f"{rows}</hp:tbl>"
    )
    return f'<hp:run charPrIDRef="0">{tbl}<hp:t/></hp:run>'


def picture() -> str:
    w, h = 24000, 9000  # 표시 크기 (HWPUNIT)
    pic = (
        '<hp:pic id="2" zOrder="1" numberingType="PICTURE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" '
        'dropcapstyle="None" href="" groupLevel="0" instid="2" reverse="0">'
        '<hp:offset x="0" y="0"/>'
        f'<hp:orgSz width="{w}" height="{h}"/><hp:curSz width="{w}" height="{h}"/>'
        '<hp:flip horizontal="0" vertical="0"/>'
        f'<hp:rotationInfo angle="0" centerX="{w // 2}" centerY="{h // 2}" rotateimage="1"/>'
        '<hp:renderingInfo><hc:transMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/>'
        '<hc:scaMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/>'
        '<hc:rotMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/></hp:renderingInfo>'
        '<hc:img binaryItemIDRef="image1" bright="0" contrast="0" effect="REAL_PIC" alpha="0"/>'
        f'<hp:imgRect><hc:pt0 x="0" y="0"/><hc:pt1 x="{w}" y="0"/><hc:pt2 x="{w}" y="{h}"/><hc:pt3 x="0" y="{h}"/></hp:imgRect>'
        '<hp:imgClip left="0" right="24000" top="0" bottom="9000"/>'
        '<hp:inMargin left="0" right="0" top="0" bottom="0"/><hp:imgDim dimwidth="24000" dimheight="9000"/>'
        f'<hp:effects/><hp:sz width="{w}" widthRelTo="ABSOLUTE" height="{h}" heightRelTo="ABSOLUTE" protect="0"/>'
        '<hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" '
        'vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>'
        '<hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:shapeComment>그러데이션 샘플 그림</hp:shapeComment>'
        "</hp:pic>"
    )
    return f'<hp:run charPrIDRef="0">{pic}<hp:t/></hp:run>'


def sub_list(*paras: str, v_align: str = "TOP") -> str:
    return (
        f'<hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="{v_align}" linkListIDRef="0" '
        f'linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">{"".join(paras)}</hp:subList>'
    )


def page_ctrls() -> str:
    """머리말 · 꼬리말 · 쪽 번호 위치는 첫 문단의 컨트롤로 둔다 (한글과 같은 위치)"""
    return (
        '<hp:ctrl><hp:header id="1" applyPageType="BOTH">'
        + sub_list(para("right", run("normal", "omnidoc 테스트 문서 · 머리말")))
        + '</hp:header></hp:ctrl>'
        '<hp:ctrl><hp:footer id="2" applyPageType="BOTH">'
        + sub_list(para("body", run("normal", "omnidoc 샘플 꼬리말")), v_align="BOTTOM")
        + '</hp:footer></hp:ctrl>'
        '<hp:ctrl><hp:pageNum pos="BOTTOM_CENTER" formatType="DIGIT" sideChar="-"/></hp:ctrl>'
    )


def footnote_run() -> str:
    note = (
        '<hp:ctrl><hp:footNote number="1" suffixChar="41" instId="1">'
        + sub_list(
            '<hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">'
            '<hp:run charPrIDRef="0"><hp:ctrl><hp:autoNum num="1" numType="FOOTNOTE">'
            '<hp:autoNumFormat type="DIGIT" userChar="" prefixChar="" suffixChar=")" supscript="0"/></hp:autoNum></hp:ctrl>'
            '<hp:t> 각주 내용입니다.</hp:t></hp:run></hp:p>'
        )
        + '</hp:footNote></hp:ctrl>'
    )
    return f'<hp:run charPrIDRef="0"><hp:t>각주가 붙는 문장</hp:t>{note}<hp:t>입니다.</hp:t></hp:run>'


def link_runs() -> str:
    begin = (
        '<hp:ctrl><hp:fieldBegin id="1" type="HYPERLINK" name="" editable="0" dirty="0" zorder="-1" fieldid="1">'
        '<hp:parameters cnt="2" name=""><hp:integerParam name="Prop">0</hp:integerParam>'
        '<hp:stringParam name="Command">https\\://tauri.app;1;0;0;</hp:stringParam></hp:parameters></hp:fieldBegin></hp:ctrl>'
    )
    end = '<hp:ctrl><hp:fieldEnd beginIDRef="1" fieldid="1"/></hp:ctrl>'
    return f'<hp:run charPrIDRef="0"><hp:t>링크: </hp:t>{begin}<hp:t>Tauri 누리집</hp:t>{end}<hp:t> (기본 브라우저로 열림)</hp:t></hp:run>'


def text_box() -> str:
    w, h = 30000, 6000
    rect = (
        '<hp:rect id="3" zOrder="2" numberingType="PICTURE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" '
        'dropcapstyle="None" href="" groupLevel="0" instid="3" ratio="20">'
        f'<hp:offset x="0" y="0"/><hp:orgSz width="{w}" height="{h}"/><hp:curSz width="{w}" height="{h}"/>'
        '<hp:flip horizontal="0" vertical="0"/>'
        f'<hp:rotationInfo angle="0" centerX="{w // 2}" centerY="{h // 2}" rotateimage="1"/>'
        '<hp:lineShape color="#4C6EF5" width="57" style="SOLID" endCap="FLAT" headStyle="NORMAL" tailStyle="NORMAL" '
        'headfill="1" tailfill="1" headSz="SMALL_SMALL" tailSz="SMALL_SMALL" outlineStyle="NORMAL" alpha="0"/>'
        '<hc:fillBrush><hc:winBrush faceColor="#EEF2FF" hatchColor="#000000" alpha="0"/></hc:fillBrush>'
        '<hp:shadow type="NONE" color="#B2B2B2" offsetX="0" offsetY="0" alpha="0"/>'
        '<hp:drawText lastWidth="30000" name="" editable="0">'
        + sub_list(para("center", run("bold", "글상자 안 글자")), v_align="CENTER")
        + '<hp:textMargin left="283" right="283" top="283" bottom="283"/></hp:drawText>'
        f'<hc:pt0 x="0" y="0"/><hc:pt1 x="{w}" y="0"/><hc:pt2 x="{w}" y="{h}"/><hc:pt3 x="0" y="{h}"/>'
        f'<hp:sz width="{w}" widthRelTo="ABSOLUTE" height="{h}" heightRelTo="ABSOLUTE" protect="0"/>'
        '<hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" '
        'vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="CENTER" vertOffset="0" horzOffset="0"/>'
        '<hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:shapeComment>글상자입니다.</hp:shapeComment></hp:rect>'
    )
    return f'<hp:run charPrIDRef="0">{rect}<hp:t/></hp:run>'


def section_xml() -> str:
    first = f'<hp:p id="0" paraPrIDRef="{PARA["center"]}" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">' \
            f'<hp:run charPrIDRef="{CHAR["title"]}">{SEC_PR}{page_ctrls()}<hp:t>omnidoc 테스트 문서</hp:t></hp:run></hp:p>'
    body = [
        first,
        para("right", run("normal", "2026년 10월 19일 · omnidoc")),
        para("body"),
        para("body", run("normal", "이 문서는 omnidoc의 HWPX 뷰어를 시험하려고 한컴오피스 없이 OWPML 구조를 직접 써서 만든 샘플입니다.")),
        para("heading", run("heading", "1. 글자 모양")),
        para(
            "body",
            run("normal", "보통 글자, "),
            run("bold", "굵게"),
            run("normal", ", "),
            run("italic", "기울임"),
            run("normal", ", "),
            run("underline", "밑줄"),
            run("normal", ", "),
            run("red", "빨간 글자"),
            run("normal", ", "),
            run("big", "큰 글자"),
            run("normal", "."),
        ),
        para("heading", run("heading", "2. 글머리표")),
        para("bullet", run("normal", "첫 번째 항목")),
        para("bullet", run("normal", "두 번째 항목은 일부러 길게 써서 줄이 넘어갈 때 내어쓰기가 제대로 되는지 확인합니다. 둘째 줄이 글머리표 뒤에 맞춰져야 합니다.")),
        para("bullet", run("normal", "세 번째 항목")),
        para("heading", run("heading", "3. 표")),
        para("body", table()),
        para("heading", run("heading", "4. 그림")),
        para("center", picture()),
        para("heading", run("heading", "5. 문단 정렬"), page_break=True),
        para("center", run("normal", "가운데 정렬 문단")),
        para("right", run("normal", "오른쪽 정렬 문단")),
        para("body", run("normal", "한글 문서는 받은 그대로 고쳐서 다시 보내야 하는 경우가 많으니, 저장까지 지원한다. 이 문단은 여러 줄로 넘어가도록 일부러 길게 썼습니다. 줄 간격과 양쪽 정렬이 잘 보이는지 확인하는 용도입니다.")),
        para("heading", run("heading", "6. 개요 번호 · 각주 · 링크 · 글상자")),
        para("outline1", run("normal", "개요 첫째")),
        para("outline2", run("normal", "개요 둘째 수준 하나")),
        para("outline2", run("normal", "개요 둘째 수준 둘")),
        para("outline1", run("normal", "개요 둘째")),
        para("body", footnote_run()),
        para("body", link_runs()),
        para("body", text_box()),
        para("body", run("normal", "글상자 아래 문단")),
    ]
    return f'{XML_HEAD}<hs:sec {NS}>{"".join(body)}</hs:sec>'


# ───────── 패키지 ─────────

def content_hpf() -> str:
    return (
        f'{XML_HEAD}<opf:package {NS} version="" unique-identifier="" id="">'
        "<opf:metadata><opf:title>omnidoc 테스트 문서</opf:title><opf:language>ko</opf:language></opf:metadata>"
        "<opf:manifest>"
        '<opf:item id="header" href="Contents/header.xml" media-type="application/xml"/>'
        '<opf:item id="image1" href="BinData/image1.png" media-type="image/png" isEmbeded="1"/>'
        '<opf:item id="section0" href="Contents/section0.xml" media-type="application/xml"/>'
        '<opf:item id="settings" href="settings.xml" media-type="application/xml"/>'
        "</opf:manifest>"
        '<opf:spine><opf:itemref idref="header" linear="yes"/><opf:itemref idref="section0" linear="yes"/></opf:spine>'
        "</opf:package>"
    )


FILES = {
    "version.xml": f'{XML_HEAD}<hv:HCFVersion xmlns:hv="http://www.hancom.co.kr/hwpml/2011/version" '
    'tagetApplication="WORDPROCESSOR" major="5" minor="1" micro="1" buildNumber="0" os="1" xmlVersion="1.5" '
    'application="omnidoc sample generator" appVersion="0.1.0"/>',
    "META-INF/container.xml": f'{XML_HEAD}<ocf:container xmlns:ocf="urn:oasis:names:tc:opendocument:xmlns:container" '
    'xmlns:hpf="http://www.hancom.co.kr/schema/2011/hpf"><ocf:rootfiles>'
    '<ocf:rootfile full-path="Contents/content.hpf" media-type="application/hwpml-package+xml"/>'
    '<ocf:rootfile full-path="Preview/PrvText.txt" media-type="text/plain"/></ocf:rootfiles></ocf:container>',
    "META-INF/manifest.xml": f'{XML_HEAD}<odf:manifest xmlns:odf="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"/>',
    "settings.xml": f'{XML_HEAD}<ha:HWPApplicationSetting xmlns:ha="http://www.hancom.co.kr/hwpml/2011/app" '
    'xmlns:config="urn:oasis:names:tc:opendocument:xmlns:config:1.0"><ha:CaretPosition listIDRef="0" paraIDRef="0" pos="0"/>'
    "</ha:HWPApplicationSetting>",
    "Preview/PrvText.txt": "omnidoc 테스트 문서\r\n",
}


def main() -> None:
    OUT.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(OUT, "w") as z:
        # mimetype은 압축하지 않고 맨 앞에 둔다 (ODF/EPUB 방식)
        z.writestr(zipfile.ZipInfo("mimetype"), "application/hwp+zip", compress_type=zipfile.ZIP_STORED)
        z.writestr("version.xml", FILES["version.xml"], compress_type=zipfile.ZIP_STORED)
        z.writestr("Contents/header.xml", header_xml(), compress_type=zipfile.ZIP_DEFLATED)
        z.writestr("BinData/image1.png", make_png(320, 120), compress_type=zipfile.ZIP_STORED)
        z.writestr("Contents/section0.xml", section_xml(), compress_type=zipfile.ZIP_DEFLATED)
        for name in ["Preview/PrvText.txt", "settings.xml", "META-INF/container.xml", "META-INF/manifest.xml"]:
            z.writestr(name, FILES[name], compress_type=zipfile.ZIP_DEFLATED)
        z.writestr("Contents/content.hpf", content_hpf(), compress_type=zipfile.ZIP_DEFLATED)
    print(f"wrote {OUT} ({OUT.stat().st_size:,} bytes)", file=sys.stderr)


if __name__ == "__main__":
    main()
