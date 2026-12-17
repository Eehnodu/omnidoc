//! 포맷별 파서 · 저장기.
//!
//! 각 포맷은 파일 → 공통 문서 모델(읽기), 공통 문서 모델 → 파일(쓰기)을 담당한다.
//! 문서(HWP · HWPX · DOCX)는 공통 문서 모델(crate::model)로, XLSX는 시트 모델(crate::workbook)로 변환한다.

pub(crate) mod common;
pub mod convert;
pub mod docx;
pub mod docx_write;
pub(crate) mod omml;
pub(crate) mod metafile;
pub(crate) mod chart;
pub(crate) mod hanyang;
pub mod hwp;
pub mod hwp_write;
pub mod hwpx;
pub mod hwpx_write;
pub mod legacy;
pub mod pdf;
pub mod xlsx;
pub mod xlsx_write;
pub mod vba;
#[cfg(test)]
mod edit_fuzz;

/// 병합 셀만 있는 열은 너비를 알 수 없어서, 병합 셀 너비에서 아는 열을 빼거나 남은 너비를 나눠 채운다.
pub(crate) fn resolve_col_widths(mut cols: Vec<Option<i32>>, spans: &[(usize, usize, i32)], table_width: i32) -> Vec<i32> {
    loop {
        let mut changed = false;
        for &(start, len, width) in spans {
            let end = (start + len).min(cols.len());
            let unknown: Vec<usize> = (start..end).filter(|&i| cols[i].is_none()).collect();
            if unknown.len() == 1 {
                let known: i32 = (start..end).filter_map(|i| cols[i]).sum();
                cols[unknown[0]] = Some((width - known).max(0));
                changed = true;
            }
        }
        if !changed {
            break;
        }
    }
    let known: i32 = cols.iter().flatten().sum();
    let missing = cols.iter().filter(|c| c.is_none()).count() as i32;
    let fill = if missing > 0 { ((table_width - known) / missing).max(0) } else { 0 };
    cols.into_iter().map(|c| c.unwrap_or(fill)).collect()
}
