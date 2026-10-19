param([Parameter(Mandatory)][string]$OutDir)

$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory -Force $OutDir | Out-Null

function Was-Running($name) { [bool](Get-Process -Name $name -ErrorAction SilentlyContinue) }
function Release($o) { if ($o) { [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($o) } }

# ───────── Word: DOCX · DOC · PDF ─────────
$wordWasRunning = Was-Running 'WINWORD'
$word = New-Object -ComObject Word.Application
$word.DisplayAlerts = 0
$doc = $word.Documents.Add()
$sel = $word.Selection

function Para($style, $text) {
  $sel.Style = $doc.Styles.Item([int]$style)
  $sel.TypeText($text)
  $sel.TypeParagraph()
}

Para -63 'omnidoc 테스트 문서'
Para -1 '이 문서는 omnidoc 뷰어 테스트용으로 Microsoft Word에서 자동 생성했습니다.'
Para -2 '1. 글자 모양'
$sel.Style = $doc.Styles.Item([int]-1)
$sel.TypeText('보통 글자, ')
$sel.Font.Bold = 1; $sel.TypeText('굵게'); $sel.Font.Bold = 0
$sel.TypeText(', ')
$sel.Font.Italic = 1; $sel.TypeText('기울임'); $sel.Font.Italic = 0
$sel.TypeText(', ')
$sel.Font.Underline = 1; $sel.TypeText('밑줄'); $sel.Font.Underline = 0
$sel.TypeText(', ')
$sel.Font.Color = 255; $sel.TypeText('빨간 글자'); $sel.Font.Color = -16777216
$sel.TypeText(', ')
$sel.Font.Size = 16; $sel.TypeText('큰 글자'); $sel.Font.Size = 11
$sel.TypeText('.')
$sel.TypeParagraph()

Para -2 '2. 목록'
Para -49 '첫 번째 항목'
Para -49 '두 번째 항목'
Para -49 '세 번째 항목'

Para -2 '3. 표'
$sel.Style = $doc.Styles.Item([int]-1)
$table = $doc.Tables.Add($sel.Range, 4, 3)
$table.Borders.Enable = 1
$rows = @(@('항목', '담당', '기한'), @('TXT · MD · CSV 뷰어', '이도윤', '10/24'), @('HWPX 열람', '김하늘', '11/07'), @('앱 아이콘', '박서연', '10/21'))
for ($r = 0; $r -lt 4; $r++) { for ($c = 0; $c -lt 3; $c++) { $table.Cell($r + 1, $c + 1).Range.Text = $rows[$r][$c] } }
$table.Rows.Item(1).Range.Font.Bold = 1
$table.Rows.Item(1).Shading.BackgroundPatternColor = 15132390
$sel.EndKey(6) | Out-Null
$sel.TypeParagraph()

Para -2 '4. 문단 정렬'
$sel.Style = $doc.Styles.Item([int]-1)
$sel.ParagraphFormat.Alignment = 1; $sel.TypeText('가운데 정렬 문단'); $sel.TypeParagraph()
$sel.ParagraphFormat.Alignment = 2; $sel.TypeText('오른쪽 정렬 문단'); $sel.TypeParagraph()
$sel.ParagraphFormat.Alignment = 0
$sel.TypeText('한글 문서는 받은 그대로 고쳐서 다시 보내야 하는 경우가 많으니, 저장까지 지원한다. 이 문단은 여러 줄로 넘어가도록 일부러 길게 썼습니다. 줄 간격과 양쪽 정렬이 잘 보이는지 확인하는 용도입니다.')

$doc.SaveAs2([string](Join-Path $OutDir 'sample.docx'), 16)
$doc.SaveAs2([string](Join-Path $OutDir 'sample.doc'), 0)
$doc.SaveAs2([string](Join-Path $OutDir 'sample.pdf'), 17)
$doc.Close(0)
Release $doc
if (-not $wordWasRunning) { $word.Quit() }
Release $word
Write-Output 'word: ok'

# ───────── Excel: XLSX · XLS ─────────
$excelWasRunning = Was-Running 'EXCEL'
$excel = New-Object -ComObject Excel.Application
$excel.DisplayAlerts = $false
$wb = $excel.Workbooks.Add()
while ($wb.Worksheets.Count -lt 2) { [void]$wb.Worksheets.Add([Type]::Missing, $wb.Worksheets.Item($wb.Worksheets.Count)) }
$ws = $wb.Worksheets.Item(1)
$ws.Name = '매출'
$header = @('월', '지역', '제품', '수량', '단가', '매출')
for ($c = 0; $c -lt $header.Count; $c++) { $ws.Cells.Item(1, $c + 1).Value2 = $header[$c] }
$regions = '서울', '부산', '대구', '광주', '대전'
$products = '노트북', '모니터', '키보드', '마우스'
$prices = 1290000, 349000, 89000, 39000
for ($i = 0; $i -lt 12; $i++) {
  $row = $i + 2
  $ws.Cells.Item($row, 1).Value2 = ('2026-{0:D2}' -f ($i + 1))
  $ws.Cells.Item($row, 2).Value2 = $regions[$i % 5]
  $ws.Cells.Item($row, 3).Value2 = $products[$i % 4]
  $ws.Cells.Item($row, 4).Value2 = [double](10 + (($i * 37) % 90))
  $ws.Cells.Item($row, 5).Value2 = [double]$prices[$i % 4]
  $ws.Cells.Item($row, 6).Formula = "=D$row*E$row"
}
$ws.Cells.Item(14, 5).Value2 = '합계'
$ws.Cells.Item(14, 6).Formula = '=SUM(F2:F13)'
$ws.Range('E2:F14').NumberFormat = '#,##0'
$ws.Range('A1:F1').Font.Bold = $true
$ws.Range('A1:F1').Interior.Color = 15132390
$ws.Range('E14:F14').Font.Bold = $true
[void]$ws.Range('A1:F14').Columns.AutoFit()

$ws2 = $wb.Worksheets.Item(2)
$ws2.Name = '메모'
$ws2.Cells.Item(1, 1).Value2 = '두 번째 시트입니다. 시트 탭 전환을 확인하는 용도.'
$ws2.Cells.Item(3, 1).Value2 = '병합된 셀'
[void]$ws2.Range('A3:C3').Merge()
$ws2.Range('A3:C3').HorizontalAlignment = -4108
$ws.Activate()

$wb.SaveAs([string](Join-Path $OutDir 'sample.xlsx'), 51)
$wb.SaveAs([string](Join-Path $OutDir 'sample.xls'), 56)
$wb.Close($false)
Release $ws2; Release $ws; Release $wb
if (-not $excelWasRunning) { $excel.Quit() }
Release $excel
Write-Output 'excel: ok'

# ───────── PowerPoint: PPTX · PPT ─────────
# PowerPoint는 인스턴스가 하나뿐이라, 이미 켜져 있으면 Quit 하지 않는다.
$pptWasRunning = Was-Running 'POWERPNT'
$ppt = New-Object -ComObject PowerPoint.Application
$pres = $ppt.Presentations.Add(0)

$s1 = $pres.Slides.Add(1, 1)
$s1.Shapes.Item(1).TextFrame.TextRange.Text = 'omnidoc 테스트 발표'
$s1.Shapes.Item(2).TextFrame.TextRange.Text = 'PowerPoint에서 자동 생성한 샘플'

$s2 = $pres.Slides.Add(2, 2)
$s2.Shapes.Item(1).TextFrame.TextRange.Text = '1단계 범위'
$s2.Shapes.Item(2).TextFrame.TextRange.Text = "TXT · MD · CSV 뷰어`rHWPX 열람`rDOCX · XLSX 뷰어`r앱 아이콘과 디자인"

$s3 = $pres.Slides.Add(3, 11)
$s3.Shapes.Item(1).TextFrame.TextRange.Text = '일정'
$tableShape = $s3.Shapes.AddTable(4, 3, 60, 140, 600, 200)
$cells = @(@('항목', '담당', '기한'), @('TXT · MD · CSV 뷰어', '이도윤', '10/24'), @('HWPX 열람', '김하늘', '11/07'), @('앱 아이콘', '박서연', '10/21'))
for ($r = 0; $r -lt 4; $r++) { for ($c = 0; $c -lt 3; $c++) { $tableShape.Table.Cell($r + 1, $c + 1).Shape.TextFrame.TextRange.Text = $cells[$r][$c] } }

$pres.SaveAs([string](Join-Path $OutDir 'sample.pptx'), 24)
$pres.SaveAs([string](Join-Path $OutDir 'sample.ppt'), 1)
$pres.Close()
Release $tableShape; Release $s3; Release $s2; Release $s1; Release $pres
if (-not $pptWasRunning) { $ppt.Quit() }
Release $ppt
Write-Output 'powerpoint: ok'

[GC]::Collect()
[GC]::WaitForPendingFinalizers()



