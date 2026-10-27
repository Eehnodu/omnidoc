//! 고침 적용 → 새 PDF 바이트. 문서 정보 읽기 (meta).

use super::annot::{self, Ctx};
use super::content::{self, FontInfo, Op, Resources, M};
use super::crypt::{random_bytes, Crypt};
use super::draw::{n, pdf_date, Draw};
use super::file::PdfFile;
use super::font::FontBook;
use super::form;
use super::object::{decode_text, nums, Dict, Obj, Stream};
use super::write::{write_full, write_incremental, Store, WriteOpts};
use super::*;
use std::collections::{HashMap, HashSet};
use std::path::Path;

fn read(path: &Path) -> Result<Vec<u8>, String> {
    std::fs::read(path).map_err(|e| format!("파일을 열 수 없습니다: {e}"))
}

fn open(path: &Path, password: &str) -> Result<PdfFile, String> {
    PdfFile::open(read(path)?, password).map_err(|e| match e {
        file::PdfError::Password => format!("{}: 암호가 맞지 않습니다.", path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()),
        file::PdfError::Other(s) => s,
    })
}

/// 원본(없으면 새 문서)에 고침을 적용한 PDF 바이트
pub fn save(base_path: Option<&Path>, password: &str, edits: &PdfEdits) -> Result<Vec<u8>, String> {
    let base = match base_path {
        Some(p) => Some(open(p, password)?),
        None => None,
    };
    let extras: Vec<PdfFile> = edits.files.iter().map(|f| open(Path::new(&f.path), &f.password)).collect::<Result<_, _>>()?;
    apply(base.as_ref(), &extras, edits)
}

pub fn apply(base: Option<&PdfFile>, extras: &[PdfFile], edits: &PdfEdits) -> Result<Vec<u8>, String> {
    let mut store = Store::new(base);
    let mut book = FontBook::default();
    let (root_num, mut root) = match base.and_then(|b| b.trailer.get("Root").and_then(Obj::as_ref).map(|r| (r.0, b.root_dict().unwrap_or_default()))) {
        Some(x) => x,
        None => (store.alloc(), Dict::new().with("Type", Obj::name("Catalog"))),
    };

    // ── 1. 원래 주석 고치기 · 지우기
    let mut killed_annots: HashSet<u32> = HashSet::new();
    let page_list = base.map(|b| b.pages()).unwrap_or_default();
    for ch in &edits.annot_changes {
        let Some(num) = form::parse_id(&ch.id) else { continue };
        let Some(obj) = store.get(num) else { continue };
        let Some(mut d) = obj.as_dict().cloned() else { continue };
        if ch.delete {
            killed_annots.insert(num);
            if let Some(Obj::Ref(p, _)) = d.get("Popup") {
                killed_annots.insert(*p);
            }
            continue;
        }
        if let Some(rep) = &ch.replace {
            let page = d.get("P").cloned().or_else(|| page_list.iter().find(|p| annots_of(&store, &p.dict).contains(&num)).map(|p| Obj::Ref(p.num, p.gn))).unwrap_or(Obj::Null);
            let ids = HashMap::new();
            let ctx = Ctx { page, pages: &[], ids: &ids };
            if let Some(mut nd) = annot::build(&mut store, &mut book, rep, &ctx) {
                for k in ["Popup", "IRT", "RT", "NM", "StructParent", "CreationDate", "OC"] {
                    if let Some(v) = d.get(k) {
                        nd.set(k, v.clone());
                    }
                }
                store.set(num, nd);
            }
            continue;
        }
        if let Some(new) = ch.rect {
            if let Some(old) = form::rect_of(&store.dget(&d, "Rect")) {
                move_annot(&mut d, old, new);
            }
        }
        if let Some(c) = &ch.contents {
            d.set("Contents", Obj::text(c));
            d.remove("RC");
        }
        if let Some(a) = &ch.author {
            d.set("T", Obj::text(a));
        }
        if let Some(s) = &ch.state {
            d.set("State", Obj::name(s));
            d.set("StateModel", Obj::str("Review"));
        }
        if let Some(h) = ch.hidden {
            let f = d.get("F").and_then(Obj::as_int).unwrap_or(0);
            d.set("F", if h { f | 2 } else { f & !2 });
        }
        d.set("M", Obj::str(&pdf_date()));
        store.set(num, d);
    }

    // ── 2. 양식 값 · 필드 지우기
    for fv in &edits.fields {
        form::set_value(&mut store, &mut book, &fv.id, &fv.value);
    }
    for id in &edits.remove_fields {
        if let Some(w) = form::remove(&mut store, &root, id) {
            killed_annots.insert(w);
        }
    }

    // ── 3. 쪽 구성
    let structure = edits.pages.is_some() || base.is_none();
    let mut final_pages: Vec<u32> = Vec::new();
    let mut kill: HashSet<u32> = HashSet::new();
    if !structure {
        for p in &page_list {
            final_pages.push(p.num);
        }
    } else {
        let specs: Vec<PageSpec> = edits.pages.clone().unwrap_or_default();
        let base_pages = &page_list;
        let used: HashSet<u32> = specs.iter().filter(|s| s.src == 0).filter_map(|s| base_pages.get(s.index)).map(|p| p.num).collect();
        if let Some(b) = base {
            kill.extend(b.page_tree_nodes());
            kill.extend(base_pages.iter().map(|p| p.num).filter(|n| !used.contains(n)));
        }
        // 다른 파일: 쓰는 쪽은 미리 번호를 잡고, 안 쓰는 쪽 · 쪽 트리는 따라가지 않는다
        let extra_pages: Vec<Vec<file::Page>> = extras.iter().map(|f| f.pages()).collect();
        let mut maps: Vec<HashMap<u32, u32>> = vec![HashMap::new(); extras.len()];
        let mut extra_kill: Vec<HashSet<u32>> = Vec::new();
        for (i, f) in extras.iter().enumerate() {
            let mut k: HashSet<u32> = f.page_tree_nodes();
            let used_here: HashSet<u32> = specs.iter().filter(|s| s.src == i as i32 + 1).filter_map(|s| extra_pages[i].get(s.index)).map(|p| p.num).collect();
            k.extend(extra_pages[i].iter().map(|p| p.num).filter(|n| !used_here.contains(n)));
            extra_kill.push(k);
        }
        let pages_root = store.alloc();
        let mut seen: HashSet<(i32, u32)> = HashSet::new();
        for spec in &specs {
            let (num, mut dict) = match spec.src {
                -1 => {
                    let [w, h] = spec.size.unwrap_or([595.0, 842.0]);
                    (store.alloc(), Dict::new().with("Type", Obj::name("Page")).with("MediaBox", nums(&[0.0, 0.0, w, h])).with("Resources", Dict::new()))
                }
                0 => {
                    let Some(p) = base_pages.get(spec.index) else { continue };
                    let mut d = store.get(p.num).and_then(|o| o.as_dict().cloned()).unwrap_or_else(|| p.dict.clone());
                    for k in ["Resources", "MediaBox", "CropBox", "Rotate"] {
                        if !d.has(k) {
                            if let Some(v) = p.dict.get(k) {
                                d.set(k, v.clone());
                            }
                        }
                    }
                    if seen.insert((0, p.num)) {
                        (p.num, d)
                    } else {
                        let n = store.alloc();
                        let d = duplicate_annots(&mut store, d, Obj::Ref(n, 0));
                        (n, d)
                    }
                }
                s => {
                    let i = (s - 1) as usize;
                    let Some(f) = extras.get(i) else { continue };
                    let Some(p) = extra_pages[i].get(spec.index) else { continue };
                    let first = seen.insert((s, p.num));
                    let mut d = p.dict.clone();
                    d.remove("Parent");
                    let killset = extra_kill[i].clone();
                    let skip = move |n: u32| if killset.contains(&n) { Some(Obj::Null) } else { None };
                    if first {
                        let n = match maps[i].get(&p.num) {
                            Some(&n) => n,
                            None => {
                                let n = store.alloc();
                                maps[i].insert(p.num, n);
                                n
                            }
                        };
                        let Obj::Dict(nd) = store.import(f, &Obj::Dict(d), &mut maps[i], &skip) else { continue };
                        (n, nd)
                    } else {
                        let n = store.alloc();
                        let Obj::Dict(nd) = store.import(f, &Obj::Dict(d), &mut maps[i], &skip) else { continue };
                        let nd = duplicate_annots(&mut store, nd, Obj::Ref(n, 0));
                        (n, nd)
                    }
                }
            };
            let rot = dict.get("Rotate").and_then(Obj::as_int).unwrap_or(0) + spec.rotate as i64;
            let rot = rot.rem_euclid(360) / 90 * 90;
            if rot == 0 {
                dict.remove("Rotate");
            } else {
                dict.set("Rotate", rot);
            }
            if let Some(c) = spec.crop {
                dict.set("CropBox", nums(&c));
            }
            dict.set("Type", Obj::name("Page"));
            dict.set("Parent", Obj::Ref(pages_root, 0));
            store.set(num, dict);
            final_pages.push(num);
        }
        if final_pages.is_empty() {
            return Err("쪽이 하나도 없는 문서는 저장할 수 없습니다.".into());
        }
        let kids: Vec<Obj> = final_pages.iter().map(|&n| store.ref_of(n)).collect();
        store.set(pages_root, Dict::new().with("Type", Obj::name("Pages")).with("Kids", Obj::Array(kids)).with("Count", final_pages.len()));
        root.set("Pages", Obj::Ref(pages_root, 0));
        root.remove("StructTreeRoot");
        root.remove("MarkInfo");
        root.remove("PageLabels");
        if let Some(Obj::Array(a)) = root.get("OpenAction") {
            if a.first().and_then(Obj::as_ref).is_some_and(|r| kill.contains(&r.0)) {
                root.remove("OpenAction");
            }
        }
        // 다른 파일에서 온 양식 필드
        let imported_widgets: Vec<u32> = final_pages.iter().flat_map(|&p| annots_of_num(&store, p)).filter(|&a| maps.iter().any(|m| m.values().any(|&v| v == a))).collect();
        let mut tops: Vec<u32> = Vec::new();
        for w in imported_widgets {
            let Some(o) = store.get(w) else { continue };
            let Some(d) = o.as_dict() else { continue };
            if d.name("Subtype") != Some(b"Widget") {
                continue;
            }
            let mut top = w;
            for _ in 0..16 {
                match store.get(top).and_then(|o| o.as_dict().and_then(|d| d.get("Parent").and_then(Obj::as_ref))) {
                    Some((p, _)) => top = p,
                    None => break,
                }
            }
            if !tops.contains(&top) {
                tops.push(top);
            }
        }
        if !tops.is_empty() {
            let f = form::acroform(&mut store, &mut root);
            if let Some(mut o) = store.get(f) {
                if let Some(d) = o.as_dict_mut() {
                    let mut fields = d.get("Fields").and_then(Obj::as_array).cloned().unwrap_or_default();
                    fields.extend(tops.iter().map(|&t| Obj::Ref(t, 0)));
                    d.set("Fields", Obj::Array(fields));
                }
                store.set(f, o);
            }
        }
    }
    let page_refs: Vec<Obj> = final_pages.iter().map(|&n| store.ref_of(n)).collect();

    // 지운 주석 · 지운 쪽을 가리키는 링크를 쪽에서 뺀다
    for &p in &final_pages {
        let list = annots_of_num(&store, p);
        let keep: Vec<u32> = list
            .iter()
            .copied()
            .filter(|a| !killed_annots.contains(a))
            .filter(|&a| {
                if kill.is_empty() {
                    return true;
                }
                let Some(o) = store.get(a) else { return false };
                let Some(d) = o.as_dict() else { return false };
                // 같은 쪽을 쓰는 다른 쪽의 위젯이 이미 다른 쪽에 붙었으면 그대로
                let dest = d.get("Dest").cloned().or_else(|| store.dget(d, "A").as_dict().and_then(|a| a.get("D").cloned()));
                !matches!(dest.map(|x| store.resolve(&x)), Some(Obj::Array(a)) if a.first().and_then(Obj::as_ref).is_some_and(|r| kill.contains(&r.0)))
            })
            .collect();
        if keep.len() != list.len() {
            set_annots(&mut store, p, keep);
        }
    }
    if structure {
        // 남은 쪽에 없는 위젯은 필드 트리에서 뺀다
        prune_fields(&mut store, &root, &final_pages);
    }

    // ── 4. 꾸밈 지우기 · 가리기 · 내용 넣기
    if !edits.remove_artifacts.is_empty() {
        let kinds: Vec<&str> = edits.remove_artifacts.iter().map(String::as_str).collect();
        for &p in &final_pages {
            if let Some(ops) = page_ops(&store, p) {
                let (ops, changed) = content::remove_artifacts(ops, &kinds);
                if changed {
                    set_page_content(&mut store, p, content::write_ops(&ops));
                }
            }
        }
    }
    for r in &edits.redactions {
        let Some(&p) = final_pages.get(r.page) else { continue };
        apply_redaction(&mut store, &mut book, p, r);
    }
    let mut behind: HashMap<usize, Draw> = HashMap::new();
    let mut front: HashMap<usize, Draw> = HashMap::new();
    for item in &edits.content {
        if item.page >= final_pages.len() {
            continue;
        }
        let d = if item.behind { behind.entry(item.page).or_default() } else { front.entry(item.page).or_default() };
        draw_item(&mut store, &mut book, d, item);
    }
    for (page, d) in behind {
        add_content(&mut store, final_pages[page], d, true);
    }
    for (page, d) in front {
        add_content(&mut store, final_pages[page], d, false);
    }

    // ── 5. 새 주석 · 새 필드
    let mut ids: HashMap<String, Obj> = HashMap::new();
    for ch in &edits.annot_changes {
        if let Some(n) = form::parse_id(&ch.id) {
            ids.insert(ch.id.clone(), store.ref_of(n));
        }
    }
    for a in &edits.annots {
        let Some(&p) = final_pages.get(a.page) else { continue };
        // 원래 주석에 단 답글 (id "12R")
        if let Some(n) = form::parse_id(&a.irt) {
            ids.entry(a.irt.clone()).or_insert_with(|| store.ref_of(n));
        }
        let ctx = Ctx { page: store.ref_of(p), pages: &page_refs, ids: &ids };
        let Some(d) = annot::build(&mut store, &mut book, a, &ctx) else { continue };
        let r = store.add(d);
        if !a.id.is_empty() {
            ids.insert(a.id.clone(), r.clone());
        }
        let mut list = annots_of_num(&store, p);
        list.push(r.as_ref().unwrap().0);
        set_annots(&mut store, p, list);
    }
    if !edits.new_fields.is_empty() {
        let f = form::acroform(&mut store, &mut root);
        let mut groups = HashMap::new();
        for nf in &edits.new_fields {
            let Some(&p) = final_pages.get(nf.page) else { continue };
            let pr = store.ref_of(p);
            if let Some(w) = form::create(&mut store, &mut book, f, nf, pr, &mut groups) {
                let mut list = annots_of_num(&store, p);
                list.push(w.as_ref().unwrap().0);
                set_annots(&mut store, p, list);
            }
        }
    }

    // ── 6. 합치기 (주석 · 양식 → 쪽 내용)
    if edits.flatten {
        for &p in &final_pages {
            flatten_page(&mut store, p);
        }
        root.remove("AcroForm");
    }

    // ── 7. 책갈피 · 첨부 · 쪽 번호 · 보기 설정
    if let Some(items) = &edits.outline {
        if items.is_empty() {
            root.remove("Outlines");
        } else {
            let o = build_outline(&mut store, items, &page_refs);
            root.set("Outlines", o);
        }
    }
    if !edits.attachments_add.is_empty() || !edits.attachments_remove.is_empty() {
        update_attachments(&mut store, &mut root, edits)?;
    }
    if let Some(labels) = &edits.page_labels {
        if labels.is_empty() {
            root.remove("PageLabels");
        } else {
            let mut arr = Vec::new();
            for l in labels {
                let mut d = Dict::new();
                if !l.style.is_empty() {
                    d.set("S", Obj::name(&l.style));
                }
                if !l.prefix.is_empty() {
                    d.set("P", Obj::text(&l.prefix));
                }
                if l.first > 1 {
                    d.set("St", l.first);
                }
                arr.push(Obj::from(l.start));
                arr.push(Obj::Dict(d));
            }
            root.set("PageLabels", Dict::new().with("Nums", Obj::Array(arr)));
        }
    }
    if let Some(v) = &edits.view {
        set_view(&mut root, v, &page_refs);
    }

    // ── 8. 문서 정보
    let mut trailer = Dict::new();
    let info_num = match base.and_then(|b| b.trailer.get("Info").and_then(Obj::as_ref)) {
        Some((n, _)) => n,
        None => store.alloc(),
    };
    let mut info = store.get(info_num).and_then(|o| o.as_dict().cloned()).unwrap_or_default();
    if let Some(i) = &edits.info {
        for (k, v) in [("Title", &i.title), ("Author", &i.author), ("Subject", &i.subject), ("Keywords", &i.keywords), ("Creator", &i.creator)] {
            if v.is_empty() {
                info.remove(k);
            } else {
                info.set(k, Obj::text(v));
            }
        }
        // XMP 와 어긋나지 않게 (Acrobat 은 XMP 를 먼저 본다)
        root.remove("Metadata");
        if !i.title.is_empty() {
            let mut vp = store.dget(&root, "ViewerPreferences").as_dict().cloned().unwrap_or_default();
            vp.set("DisplayDocTitle", true);
            root.set("ViewerPreferences", vp);
        }
    }
    if !info.has("Producer") {
        info.set("Producer", Obj::str("omnidoc"));
    }
    if !info.has("CreationDate") {
        info.set("CreationDate", Obj::str(&pdf_date()));
    }
    info.set("ModDate", Obj::str(&pdf_date()));
    store.set(info_num, info);
    store.set(root_num, root);
    trailer.set("Root", store.ref_of(root_num));
    trailer.set("Info", store.ref_of(info_num));
    let id0 = base.and_then(|b| b.trailer.get("ID").and_then(Obj::as_array).and_then(|a| a.first().cloned())).unwrap_or_else(|| Obj::Str(random_bytes(16)));
    trailer.set("ID", vec![id0.clone(), Obj::Str(random_bytes(16))]);

    book.finish(&mut store);

    // ── 9. 암호
    let crypt: Option<(Crypt, Dict)> = match &edits.security {
        Some(s) if s.remove => None,
        Some(s) if !s.user.is_empty() || !s.owner.is_empty() => {
            let mut p: i32 = -3904; // 0xFFFFF0C0: 7·8번, 13~32번 비트
            if s.print {
                p |= 4 | 2048;
            }
            if s.modify {
                p |= 8;
            }
            if s.copy {
                p |= 16;
            }
            if s.annotate {
                p |= 32;
            }
            if s.fill {
                p |= 256;
            }
            p |= 512;
            if s.assemble {
                p |= 1024;
            }
            let owner = if s.owner.is_empty() { String::from_utf8_lossy(&random_bytes(12).iter().map(|b| b'a' + b % 26).collect::<Vec<_>>()).into_owned() } else { s.owner.clone() };
            if s.aes128 {
                Some(Crypt::new_r4(&s.user, &owner, p, id0.as_str().unwrap_or(&[])))
            } else {
                Some(Crypt::new_r6(&s.user, &owner, p))
            }
        }
        _ => base.and_then(|b| b.crypt.clone().zip(b.encrypt.clone())),
    };
    let version = base.map(|b| b.version.clone()).unwrap_or_else(|| "1.7".into());
    let version = if crypt.as_ref().is_some_and(|c| c.0.revision >= 5) && version.as_str() < "1.7" { "1.7".to_string() } else { version };
    let opts = WriteOpts { crypt, compact: edits.compact, compress: true, version };
    let signed = base.is_some_and(has_signatures);
    let bytes = match base {
        Some(b) if signed && !structure && edits.security.is_none() && !edits.compact => {
            if let Some(e) = b.trailer.get("Encrypt") {
                trailer.set("Encrypt", e.clone());
            }
            write_incremental(&store, b, &trailer, &opts)
        }
        _ => write_full(&store, &trailer, &kill, &opts),
    };
    Ok(bytes)
}

// ───── 주석 목록 ─────

fn annots_of(store: &Store, page: &Dict) -> Vec<u32> {
    match store.dget(page, "Annots") {
        Obj::Array(a) => a.iter().filter_map(|x| x.as_ref().map(|r| r.0)).collect(),
        _ => vec![],
    }
}

fn annots_of_num(store: &Store, page: u32) -> Vec<u32> {
    store.get(page).and_then(|o| o.as_dict().map(|d| annots_of(store, d))).unwrap_or_default()
}

fn set_annots(store: &mut Store, page: u32, list: Vec<u32>) {
    let Some(mut o) = store.get(page) else { return };
    let refs: Vec<Obj> = list.iter().map(|&n| store.ref_of(n)).collect();
    if let Some(d) = o.as_dict_mut() {
        if refs.is_empty() {
            d.remove("Annots");
        } else {
            d.set("Annots", Obj::Array(refs));
        }
    }
    store.set(page, o);
}

/// 같은 쪽을 두 번 넣을 때: 위젯 · 팝업이 아닌 주석은 새 객체로 복사
fn duplicate_annots(store: &mut Store, mut d: Dict, page: Obj) -> Dict {
    let list = annots_of(store, &d);
    let mut out = Vec::new();
    for a in list {
        let Some(o) = store.get(a) else { continue };
        let Some(mut ad) = o.as_dict().cloned() else { continue };
        if matches!(ad.name("Subtype"), Some(b"Widget") | Some(b"Popup")) {
            continue;
        }
        ad.remove("Popup");
        ad.remove("IRT");
        ad.set("P", page.clone());
        out.push(store.add(ad));
    }
    if out.is_empty() {
        d.remove("Annots");
    } else {
        d.set("Annots", Obj::Array(out));
    }
    d
}

/// 주석 옮기기 · 크기 바꾸기: Rect 와 좌표 배열을 같은 변환으로
fn move_annot(d: &mut Dict, old: Rect, new: Rect) {
    let (ow, oh) = ((old[2] - old[0]).abs().max(0.01), (old[3] - old[1]).abs().max(0.01));
    let (sx, sy) = ((new[2] - new[0]).abs() / ow, (new[3] - new[1]).abs() / oh);
    let (ox, oy) = (old[0].min(old[2]), old[1].min(old[3]));
    let (nx, ny) = (new[0].min(new[2]), new[1].min(new[3]));
    let tf = |v: &[f64]| -> Vec<f64> { v.chunks(2).flat_map(|c| [nx + (c[0] - ox) * sx, ny + (c.get(1).copied().unwrap_or(0.0) - oy) * sy]).collect() };
    d.set("Rect", nums(&new));
    for k in ["QuadPoints", "Vertices", "L", "CL"] {
        if let Some(v) = d.get(k).and_then(Obj::as_numbers) {
            d.set(k, nums(&tf(&v)));
        }
    }
    if let Some(Obj::Array(ink)) = d.get("InkList").cloned() {
        d.set("InkList", Obj::Array(ink.iter().filter_map(|p| p.as_numbers()).map(|p| nums(&tf(&p))).collect()));
    }
}

/// 남은 쪽에 붙지 않은 위젯을 필드 트리에서 뺀다
fn prune_fields(store: &mut Store, root: &Dict, pages: &[u32]) {
    let Some(Obj::Ref(form, _)) = root.get("AcroForm").cloned() else { return };
    let live: HashSet<u32> = pages.iter().flat_map(|&p| annots_of_num(store, p)).collect();
    let Some(o) = store.get(form) else { return };
    let Some(mut fd) = o.as_dict().cloned() else { return };
    let fields: Vec<Obj> = match store.dget(&fd, "Fields") {
        Obj::Array(a) => a,
        _ => return,
    };
    fn keep(store: &mut Store, n: u32, live: &HashSet<u32>, depth: usize) -> bool {
        if depth > 16 {
            return false;
        }
        let Some(o) = store.get(n) else { return false };
        let Some(mut d) = o.as_dict().cloned() else { return false };
        let kids = match store.dget(&d, "Kids") {
            Obj::Array(k) if !k.is_empty() => k,
            _ => return live.contains(&n),
        };
        let kept: Vec<Obj> = kids.into_iter().filter(|k| k.as_ref().is_some_and(|r| keep(store, r.0, live, depth + 1))).collect();
        if kept.is_empty() {
            return live.contains(&n);
        }
        d.set("Kids", Obj::Array(kept));
        store.set(n, d);
        true
    }
    let kept: Vec<Obj> = fields.into_iter().filter(|f| f.as_ref().is_some_and(|r| keep(store, r.0, &live, 0))).collect();
    fd.set("Fields", Obj::Array(kept));
    store.set(form, fd);
}

fn has_signatures(b: &PdfFile) -> bool {
    let Some(root) = b.root_dict() else { return false };
    let Some(form) = b.dget(&root, "AcroForm").as_dict().cloned() else { return false };
    if b.dget(&form, "SigFlags").as_int().unwrap_or(0) & 1 != 0 {
        return true;
    }
    let mut stack: Vec<Obj> = b.dget(&form, "Fields").as_array().cloned().unwrap_or_default();
    let mut n = 0;
    while let Some(f) = stack.pop() {
        n += 1;
        if n > 5000 {
            break;
        }
        let d = b.resolve(&f);
        let Some(d) = d.as_dict() else { continue };
        if d.name("FT") == Some(b"Sig") && d.has("V") {
            return true;
        }
        if let Obj::Array(k) = b.dget(d, "Kids") {
            stack.extend(k);
        }
    }
    false
}

// ───── 쪽 내용 ─────

fn content_bytes(store: &Store, page: &Dict) -> Option<Vec<u8>> {
    let streams: Vec<Obj> = match page.get("Contents") {
        Some(Obj::Array(a)) => a.clone(),
        Some(r @ Obj::Ref(..)) => match store.resolve(r) {
            Obj::Array(a) => a,
            _ => vec![r.clone()],
        },
        Some(s @ Obj::Stream(_)) => vec![s.clone()],
        _ => vec![],
    };
    let mut out = Vec::new();
    for s in streams {
        let Obj::Stream(st) = store.resolve(&s) else { continue };
        out.extend_from_slice(&super::filters::decode(&st.dict, &st.data)?);
        out.push(b'\n');
    }
    Some(out)
}

fn page_ops(store: &Store, page: u32) -> Option<Vec<Op>> {
    let d = store.get(page)?.as_dict()?.clone();
    Some(content::parse_ops(&content_bytes(store, &d)?))
}

fn set_page_content(store: &mut Store, page: u32, data: Vec<u8>) {
    let r = store.add(Stream { dict: Dict::new(), data });
    if let Some(mut o) = store.get(page) {
        if let Some(d) = o.as_dict_mut() {
            d.set("Contents", r);
        }
        store.set(page, o);
    }
}

/// 쪽 자원을 (공유되지 않게) 직접 사전으로 풀어 돌려준다
fn own_resources(store: &Store, page: &Dict) -> Dict {
    let mut res = store.dget(page, "Resources").as_dict().cloned().unwrap_or_default();
    for k in ["Font", "XObject", "ExtGState"] {
        if let Some(v) = res.get(k).cloned() {
            if let Some(d) = store.resolve(&v).as_dict() {
                res.set(k, d.clone());
            }
        }
    }
    res
}

fn merge_resources(res: &mut Dict, add: &Dict) {
    for (k, v) in &add.0 {
        let key = String::from_utf8_lossy(k).into_owned();
        let mut sub = res.get(&key).and_then(Obj::as_dict).cloned().unwrap_or_default();
        if let Obj::Dict(d) = v {
            for (kk, vv) in &d.0 {
                sub.0.retain(|(x, _)| x != kk);
                sub.0.push((kk.clone(), vv.clone()));
            }
        }
        res.set(&key, sub);
    }
}

/// 그린 것을 쪽 내용 앞(배경) 또는 뒤에 붙인다
fn add_content(store: &mut Store, page: u32, d: Draw, behind: bool) {
    if d.ops.is_empty() {
        return;
    }
    let Some(o) = store.get(page) else { return };
    let Some(mut pd) = o.as_dict().cloned() else { return };
    let mut res = own_resources(store, &pd);
    merge_resources(&mut res, &d.resources());
    pd.set("Resources", res);
    let old: Vec<Obj> = match pd.get("Contents").cloned() {
        Some(Obj::Array(a)) => a,
        Some(r @ Obj::Ref(..)) => match store.resolve(&r) {
            Obj::Array(a) => a,
            _ => vec![r],
        },
        Some(other) => vec![other],
        None => vec![],
    };
    let mine = store.add(Stream { dict: Dict::new(), data: format!("q\n{}Q\n", d.ops).into_bytes() });
    let list = if behind {
        let mut v = vec![mine];
        v.extend(old);
        v
    } else {
        let q = store.add(Stream { dict: Dict::new(), data: b"q\n".to_vec() });
        let qq = store.add(Stream { dict: Dict::new(), data: b"\nQ\n".to_vec() });
        let mut v = vec![q];
        v.extend(old);
        v.push(qq);
        v.push(mine);
        v
    };
    pd.set("Contents", Obj::Array(list));
    store.set(page, pd);
}

fn draw_item(store: &mut Store, book: &mut FontBook, d: &mut Draw, it: &ContentItem) {
    let artifact = (!it.artifact.is_empty()).then(|| it.artifact.clone());
    if let Some(a) = &artifact {
        d.raw(&format!("/Artifact <</Type /Pagination /Subtype /{a}>> BDC"));
    }
    d.raw("q");
    let op = it.opacity.unwrap_or(1.0);
    d.alpha(op, op, false);
    let color = it.color.unwrap_or([0.0, 0.0, 0.0]);
    match it.kind.as_str() {
        "text" if it.invisible => {
            let family = if it.font.is_empty() { "맑은 고딕" } else { &it.font };
            let size = if it.size > 0.0 { it.size } else { 10.0 };
            if it.rotate != 0.0 {
                let (c, s) = (it.rotate.to_radians().cos(), it.rotate.to_radians().sin());
                d.raw(&format!("{} {} {} {} {} {} cm", n(c), n(s), n(-s), n(c), n(it.x), n(it.y)));
                d.invisible_text(store, book, family, size, 0.0, 0.0, it.fit_width, &it.lines.join(" "));
            } else {
                d.invisible_text(store, book, family, size, it.x, it.y, it.fit_width, &it.lines.join(" "));
            }
        }
        "text" => {
            let (c, s) = (it.rotate.to_radians().cos(), it.rotate.to_radians().sin());
            d.raw(&format!("{} {} {} {} {} {} cm", n(c), n(s), n(-s), n(c), n(it.x), n(it.y)));
            let size = if it.size > 0.0 { it.size } else { 12.0 };
            let lh = if it.line_height > 0.0 { it.line_height } else { size * 1.2 };
            let family = if it.font.is_empty() { "맑은 고딕" } else { &it.font };
            for (i, line) in it.lines.iter().enumerate() {
                let y = -(i as f64) * lh;
                let w = d.text_line(store, book, family, it.bold, it.italic, size, 0.0, y, it.align, line, color);
                if it.underline && w > 0.0 {
                    let x0 = match it.align {
                        1 => -w / 2.0,
                        2 => -w,
                        _ => 0.0,
                    };
                    d.stroke_color(color);
                    d.line_width(size / 16.0);
                    d.raw(&format!("{} {} m {} {} l S", n(x0), n(y - size * 0.12), n(x0 + w), n(y - size * 0.12)));
                }
            }
        }
        "image" => {
            if let (Some(img), Some(r)) = (&it.image, it.rect) {
                if it.rotate != 0.0 {
                    let (cx, cy) = ((r[0] + r[2]) / 2.0, (r[1] + r[3]) / 2.0);
                    let (c, s) = (it.rotate.to_radians().cos(), it.rotate.to_radians().sin());
                    d.raw(&format!("1 0 0 1 {} {} cm {} {} {} {} 0 0 cm 1 0 0 1 {} {} cm", n(cx), n(cy), n(c), n(s), n(-s), n(c), n(-cx), n(-cy)));
                }
                d.image(store, img, r);
            }
        }
        "rect" | "ellipse" | "whiteout" => {
            if let Some(r) = it.rect {
                if it.kind == "whiteout" {
                    d.fill_color(it.fill.unwrap_or([1.0, 1.0, 1.0]));
                    d.rect_path(r);
                    d.raw("f");
                } else {
                    let w = it.width.max(0.0);
                    if let Some(f) = it.fill {
                        d.fill_color(f);
                    }
                    d.stroke_color(color);
                    d.line_width(w);
                    if it.kind == "rect" {
                        d.rect_path(r);
                    } else {
                        d.ellipse_path(r);
                    }
                    d.raw(match (it.fill.is_some(), w > 0.0) {
                        (true, true) => "B",
                        (true, false) => "f",
                        _ => "S",
                    });
                }
            }
        }
        "line" => {
            if it.points.len() >= 4 {
                d.stroke_color(color);
                d.line_width(it.width.max(0.1));
                d.poly_path(&it.points, false);
                d.raw("S");
            }
        }
        _ => {}
    }
    d.raw("Q");
    if artifact.is_some() {
        d.raw("EMC");
    }
}

// ───── 가리기 ─────

struct PageRes<'a, 'b> {
    store: &'a mut Store<'b>,
    res: Dict,
    added: Vec<(Vec<u8>, Obj)>,
}

impl Resources for PageRes<'_, '_> {
    fn font(&mut self, name: &[u8]) -> Option<FontInfo> {
        let fonts = self.store.dget(&self.res, "Font");
        let f = self.store.resolve(fonts.as_dict()?.get(std::str::from_utf8(name).ok()?)?);
        let store = &*self.store;
        Some(FontInfo::from_dict(f.as_dict()?, &|o| store.resolve(o)))
    }
    fn xobject_kind(&mut self, name: &[u8]) -> Option<Vec<u8>> {
        let xs = self.store.dget(&self.res, "XObject");
        let x = self.store.resolve(xs.as_dict()?.get(std::str::from_utf8(name).ok()?)?);
        x.as_dict()?.name("Subtype").map(|s| s.to_vec())
    }
    fn redact_form(&mut self, name: &[u8], ctm: &M, rects: &[content::Rect]) -> Option<Vec<u8>> {
        let xs = self.store.dget(&self.res, "XObject");
        let Obj::Stream(s) = self.store.resolve(xs.as_dict()?.get(std::str::from_utf8(name).ok()?)?) else { return None };
        let data = super::filters::decode(&s.dict, &s.data)?;
        let m = s.dict.get("Matrix").and_then(Obj::as_numbers).filter(|v| v.len() == 6).map(|v| [v[0], v[1], v[2], v[3], v[4], v[5]]).unwrap_or(content::ID);
        let ctm2 = content::mul(&m, ctm);
        let form_res = self.store.dget(&s.dict, "Resources").as_dict().cloned().unwrap_or_else(|| self.res.clone());
        let mut sub = PageRes { store: &mut *self.store, res: form_res.clone(), added: vec![] };
        let (ops, changed) = content::redact(content::parse_ops(&data), rects, ctm2, &mut sub);
        let added = std::mem::take(&mut sub.added);
        if !changed {
            return None;
        }
        let mut res = form_res;
        if !added.is_empty() {
            let mut xo = self.store.dget(&res, "XObject").as_dict().cloned().unwrap_or_default();
            for (k, v) in added {
                xo.0.push((k, v));
            }
            res.set("XObject", xo);
        }
        let mut dict = s.dict.clone();
        for k in ["Filter", "DecodeParms", "Length"] {
            dict.remove(k);
        }
        dict.set("Resources", res);
        let r = self.store.add(Stream { dict, data: content::write_ops(&ops) });
        let new = format!("ODrf{}", r.as_ref().unwrap().0).into_bytes();
        self.added.push((new.clone(), r));
        Some(new)
    }
}

fn apply_redaction(store: &mut Store, book: &mut FontBook, page: u32, r: &Redaction) {
    let Some(o) = store.get(page) else { return };
    let Some(mut pd) = o.as_dict().cloned() else { return };
    let mut res = own_resources(store, &pd);
    if let Some(bytes) = content_bytes(store, &pd) {
        let mut pr = PageRes { store: &mut *store, res: res.clone(), added: vec![] };
        let (ops, changed) = content::redact(content::parse_ops(&bytes), &r.rects, content::ID, &mut pr);
        let added = std::mem::take(&mut pr.added);
        if changed {
            if !added.is_empty() {
                let mut xo = res.get("XObject").and_then(Obj::as_dict).cloned().unwrap_or_default();
                xo.0.extend(added);
                res.set("XObject", xo);
            }
            let c = store.add(Stream { dict: Dict::new(), data: content::write_ops(&ops) });
            pd.set("Contents", c);
        }
    }
    pd.set("Resources", res);
    // 영역에 걸친 주석 · 가리기 표시 주석은 뺀다
    let list = annots_of(store, &pd);
    let keep: Vec<Obj> = list
        .into_iter()
        .filter(|&a| {
            let Some(o) = store.get(a) else { return false };
            let Some(d) = o.as_dict() else { return false };
            if d.name("Subtype") == Some(b"Redact") {
                return false;
            }
            let Some(ar) = form::rect_of(&store.dget(d, "Rect")) else { return true };
            !r.rects.iter().any(|x| overlaps(x, &ar))
        })
        .map(|a| store.ref_of(a))
        .collect();
    if keep.is_empty() {
        pd.remove("Annots");
    } else {
        pd.set("Annots", Obj::Array(keep));
    }
    store.set(page, pd);
    if let Some(fill) = r.fill {
        let mut d = Draw::new();
        d.fill_color(fill);
        for x in &r.rects {
            d.rect_path(*x);
        }
        d.raw("f");
        if !r.overlay.is_empty() {
            let white = fill.iter().sum::<f64>() < 1.5;
            for x in &r.rects {
                let h = (x[3] - x[1]).abs();
                let size = (h * 0.7).clamp(4.0, 14.0);
                let y = x[1].min(x[3]) + (h - size * 0.72) / 2.0;
                d.raw("q");
                d.rect_path(*x);
                d.raw("W n");
                d.text_line(store, book, "맑은 고딕", false, false, size, (x[0] + x[2]) / 2.0, y, 1, &r.overlay, if white { [1.0, 1.0, 1.0] } else { [0.0, 0.0, 0.0] });
                d.raw("Q");
            }
        }
        add_content(store, page, d, false);
    }
}

fn overlaps(a: &Rect, b: &Rect) -> bool {
    let (ax0, ax1, ay0, ay1) = (a[0].min(a[2]), a[0].max(a[2]), a[1].min(a[3]), a[1].max(a[3]));
    let (bx0, bx1, by0, by1) = (b[0].min(b[2]), b[0].max(b[2]), b[1].min(b[3]), b[1].max(b[3]));
    ax0 < bx1 && bx0 < ax1 && ay0 < by1 && by0 < ay1
}

// ───── 합치기 ─────

fn flatten_page(store: &mut Store, page: u32) {
    let list = annots_of_num(store, page);
    if list.is_empty() {
        return;
    }
    let mut d = Draw::new();
    let mut keep = Vec::new();
    for a in list {
        let Some(o) = store.get(a) else { continue };
        let Some(ad) = o.as_dict().cloned() else { continue };
        let sub = ad.name("Subtype").unwrap_or(b"").to_vec();
        if sub == b"Link" {
            keep.push(a);
            continue;
        }
        if sub == b"Popup" {
            continue;
        }
        let flags = ad.get("F").and_then(Obj::as_int).unwrap_or(0);
        if flags & 2 != 0 || flags & 32 != 0 {
            continue;
        }
        let ap = store.dget(&ad, "AP");
        let Some(ap) = ap.as_dict() else { continue };
        let normal = ap.get("N").cloned().unwrap_or(Obj::Null);
        let stream_ref = match store.resolve(&normal) {
            Obj::Stream(_) => normal.clone(),
            Obj::Dict(states) => {
                let state = ad.name("AS").map(|s| s.to_vec()).unwrap_or_default();
                match states.0.iter().find(|(k, _)| *k == state) {
                    Some((_, v)) => v.clone(),
                    None => continue,
                }
            }
            _ => continue,
        };
        let Obj::Stream(s) = store.resolve(&stream_ref) else { continue };
        let Some(rect) = form::rect_of(&store.dget(&ad, "Rect")) else { continue };
        let bbox = s.dict.get("BBox").and_then(Obj::as_numbers).filter(|v| v.len() == 4).unwrap_or_else(|| vec![0.0, 0.0, 1.0, 1.0]);
        let m: M = s.dict.get("Matrix").and_then(Obj::as_numbers).filter(|v| v.len() == 6).map(|v| [v[0], v[1], v[2], v[3], v[4], v[5]]).unwrap_or(content::ID);
        // 변환한 BBox 의 둘레 상자 → Rect
        let pts = [content::apply(&m, bbox[0], bbox[1]), content::apply(&m, bbox[2], bbox[1]), content::apply(&m, bbox[0], bbox[3]), content::apply(&m, bbox[2], bbox[3])];
        let (x0, y0) = pts.iter().fold((f64::MAX, f64::MAX), |a, p| (a.0.min(p.0), a.1.min(p.1)));
        let (x1, y1) = pts.iter().fold((f64::MIN, f64::MIN), |a, p| (a.0.max(p.0), a.1.max(p.1)));
        let r = [rect[0].min(rect[2]), rect[1].min(rect[3]), rect[0].max(rect[2]), rect[1].max(rect[3])];
        let sx = if x1 > x0 { (r[2] - r[0]) / (x1 - x0) } else { 1.0 };
        let sy = if y1 > y0 { (r[3] - r[1]) / (y1 - y0) } else { 1.0 };
        let name = format!("ODfl{}", stream_ref.as_ref().map(|x| x.0).unwrap_or(a));
        let xref = match stream_ref {
            Obj::Ref(..) => stream_ref.clone(),
            _ => store.add(s.clone()),
        };
        d.xobjects.insert(name.clone(), xref);
        d.raw(&format!("q {} 0 0 {} {} {} cm /{name} Do Q", n(sx), n(sy), n(r[0] - x0 * sx), n(r[1] - y0 * sy)));
    }
    set_annots(store, page, keep);
    add_content(store, page, d, false);
}

// ───── 책갈피 ─────

fn build_outline(store: &mut Store, items: &[OutlineItem], pages: &[Obj]) -> Obj {
    let root = store.alloc();
    let (first, last, count) = outline_level(store, items, Obj::Ref(root, 0), pages);
    let mut d = Dict::new().with("Type", Obj::name("Outlines"));
    if let (Some(f), Some(l)) = (first, last) {
        d.set("First", f);
        d.set("Last", l);
        d.set("Count", count);
    }
    store.set(root, d);
    Obj::Ref(root, 0)
}

fn outline_level(store: &mut Store, items: &[OutlineItem], parent: Obj, pages: &[Obj]) -> (Option<Obj>, Option<Obj>, i64) {
    let nums_: Vec<u32> = items.iter().map(|_| store.alloc()).collect();
    let mut visible = 0;
    for (i, it) in items.iter().enumerate() {
        let me = Obj::Ref(nums_[i], 0);
        let mut d = Dict::new().with("Title", Obj::text(&it.title)).with("Parent", parent.clone());
        if i > 0 {
            d.set("Prev", Obj::Ref(nums_[i - 1], 0));
        }
        if i + 1 < items.len() {
            d.set("Next", Obj::Ref(nums_[i + 1], 0));
        }
        if !it.uri.is_empty() {
            d.set("A", Dict::new().with("S", Obj::name("URI")).with("URI", Obj::str(&it.uri)));
        } else if let Some(p) = it.page.and_then(|p| pages.get(p)) {
            let z = |v: Option<f64>| v.map(Obj::from).unwrap_or(Obj::Null);
            d.set("Dest", vec![p.clone(), Obj::name("XYZ"), z(it.left), z(it.top), z(it.zoom)]);
        }
        if let Some(c) = it.color {
            d.set("C", nums(&c));
        }
        let flags = (it.italic as i64) | ((it.bold as i64) << 1);
        if flags != 0 {
            d.set("F", flags);
        }
        visible += 1;
        if !it.children.is_empty() {
            let (f, l, c) = outline_level(store, &it.children, me.clone(), pages);
            if let (Some(f), Some(l)) = (f, l) {
                d.set("First", f);
                d.set("Last", l);
                d.set("Count", if it.open { c } else { -c });
                if it.open {
                    visible += c;
                }
            }
        }
        store.set(nums_[i], d);
    }
    (nums_.first().map(|&n| Obj::Ref(n, 0)), nums_.last().map(|&n| Obj::Ref(n, 0)), visible)
}

// ───── 첨부 파일 ─────

fn name_tree(store: &Store, node: &Obj, out: &mut Vec<(Vec<u8>, Obj)>, depth: usize) {
    if depth > 16 {
        return;
    }
    let d = store.resolve(node);
    let Some(d) = d.as_dict() else { return };
    if let Obj::Array(names) = store.dget(d, "Names") {
        for c in names.chunks(2) {
            if let (Some(k), Some(v)) = (c[0].as_str(), c.get(1)) {
                out.push((k.to_vec(), v.clone()));
            }
        }
    }
    if let Obj::Array(kids) = store.dget(d, "Kids") {
        for k in kids {
            name_tree(store, &k, out, depth + 1);
        }
    }
}

fn update_attachments(store: &mut Store, root: &mut Dict, edits: &PdfEdits) -> Result<(), String> {
    let mut names = store.dget(root, "Names").as_dict().cloned().unwrap_or_default();
    let mut list = Vec::new();
    if let Some(ef) = names.get("EmbeddedFiles").cloned() {
        name_tree(store, &ef, &mut list, 0);
    }
    list.retain(|(k, _)| !edits.attachments_remove.iter().any(|r| decode_text(k) == *r));
    for a in &edits.attachments_add {
        let data = std::fs::read(&a.path).map_err(|e| format!("첨부할 파일을 열 수 없습니다: {e}"))?;
        let size = data.len();
        let ef = store.add(Stream { dict: Dict::new().with("Type", Obj::name("EmbeddedFile")).with("Params", Dict::new().with("Size", size).with("ModDate", Obj::str(&pdf_date()))).with("Filter", Obj::name("FlateDecode")), data: super::filters::deflate(&data) });
        let mut spec = Dict::new().with("Type", Obj::name("Filespec")).with("F", Obj::text(&a.name)).with("UF", Obj::text(&a.name)).with("EF", Dict::new().with("F", ef.clone()).with("UF", ef));
        if !a.description.is_empty() {
            spec.set("Desc", Obj::text(&a.description));
        }
        let r = store.add(spec);
        list.retain(|(k, _)| decode_text(k) != a.name);
        list.push((super::object::encode_text(&a.name), r));
    }
    list.sort_by(|a, b| a.0.cmp(&b.0));
    if list.is_empty() {
        names.remove("EmbeddedFiles");
    } else {
        let arr: Vec<Obj> = list.into_iter().flat_map(|(k, v)| [Obj::Str(k), v]).collect();
        names.set("EmbeddedFiles", Dict::new().with("Names", Obj::Array(arr)));
    }
    if names.0.is_empty() {
        root.remove("Names");
    } else {
        root.set("Names", names);
    }
    Ok(())
}

fn set_view(root: &mut Dict, v: &ViewPrefs, pages: &[Obj]) {
    let set_name = |root: &mut Dict, k: &str, val: &str| {
        if val.is_empty() {
            root.remove(k);
        } else {
            root.set(k, Obj::name(val));
        }
    };
    set_name(root, "PageLayout", &v.page_layout);
    set_name(root, "PageMode", &v.page_mode);
    let mut vp = match root.get("ViewerPreferences") {
        Some(Obj::Dict(d)) => d.clone(),
        _ => Dict::new(),
    };
    for (k, on) in [("FitWindow", v.fit_window), ("CenterWindow", v.center_window), ("DisplayDocTitle", v.display_doc_title), ("HideToolbar", v.hide_toolbar), ("HideMenubar", v.hide_menubar)] {
        if on {
            vp.set(k, true);
        } else {
            vp.remove(k);
        }
    }
    root.set("ViewerPreferences", vp);
    if let Some(p) = v.open_page.and_then(|i| pages.get(i)) {
        let dest = match v.open_zoom.as_str() {
            "" | "Fit" => vec![p.clone(), Obj::name("Fit")],
            "FitH" => vec![p.clone(), Obj::name("FitH"), Obj::Null],
            "FitW" => vec![p.clone(), Obj::name("FitV"), Obj::Null],
            z => vec![p.clone(), Obj::name("XYZ"), Obj::Null, Obj::Null, Obj::from(z.parse::<f64>().unwrap_or(100.0) / 100.0)],
        };
        root.set("OpenAction", Obj::Array(dest));
    }
}

// ───── 열 때 정보 ─────

pub fn meta(path: &Path, password: &str) -> Result<PdfMeta, String> {
    let f = open(path, password)?;
    let mut m = PdfMeta { version: f.version.clone(), ..Default::default() };
    let root = f.root_dict().unwrap_or_default();
    if let Some(v) = root.name("Version") {
        let v = String::from_utf8_lossy(v).into_owned();
        if v > m.version {
            m.version = v;
        }
    }
    match (&f.crypt, &f.encrypt) {
        (Some(c), Some(e)) => {
            m.encrypted = true;
            m.owner = c.owner;
            m.permissions = c.permissions;
            let len = e.get("Length").and_then(Obj::as_int).unwrap_or(40);
            m.encryption = match c.stream {
                super::crypt::Method::Aes256 => "AES-256".into(),
                super::crypt::Method::Aes128 => "AES-128".into(),
                super::crypt::Method::Rc4 => format!("RC4 {len}비트"),
                super::crypt::Method::None => "없음".into(),
            };
        }
        _ => {
            m.owner = true;
            m.permissions = -1;
        }
    }
    m.tagged = f.dget(&root, "MarkInfo").as_dict().and_then(|d| d.get("Marked")).is_some_and(|v| *v == Obj::Bool(true));
    m.linearized = f.data.len() > 1024 && super::parse::find(&f.data[..1024], b"/Linearized").is_some();
    let pages = f.pages();
    m.page_objs = pages.iter().map(|p| p.num).collect();
    // 서명
    if let Some(form) = f.dget(&root, "AcroForm").as_dict().cloned() {
        let mut stack: Vec<(Obj, String)> = f.dget(&form, "Fields").as_array().cloned().unwrap_or_default().into_iter().map(|x| (x, String::new())).collect();
        let mut count = 0;
        while let Some((node, prefix)) = stack.pop() {
            count += 1;
            if count > 5000 {
                break;
            }
            let num = node.as_ref().map(|r| r.0);
            let d = f.resolve(&node);
            let Some(d) = d.as_dict() else { continue };
            let t = d.get("T").and_then(Obj::as_str).map(decode_text).unwrap_or_default();
            let name = if prefix.is_empty() { t } else if t.is_empty() { prefix.clone() } else { format!("{prefix}.{t}") };
            if let Obj::Array(k) = f.dget(d, "Kids") {
                stack.extend(k.into_iter().map(|x| (x, name.clone())));
            }
            if d.name("FT") != Some(b"Sig") {
                continue;
            }
            let v = f.dget(d, "V");
            let Some(sig) = v.as_dict() else { continue };
            let text = |k: &str| f.dget(sig, k).as_str().map(decode_text).unwrap_or_default();
            let br = f.dget(sig, "ByteRange").as_numbers().unwrap_or_default();
            let covers_whole = br.len() == 4 && (br[2] + br[3]) as usize >= f.data.len().saturating_sub(64);
            let page = d.get("P").and_then(Obj::as_ref).and_then(|r| pages.iter().position(|p| p.num == r.0)).or_else(|| num.and_then(|n| pages.iter().position(|p| annots_of_file(&f, &p.dict).contains(&n))));
            m.signatures.push(SignatureInfo {
                field: name,
                name: text("Name"),
                reason: text("Reason"),
                location: text("Location"),
                date: text("M"),
                filter: format!("{} {}", String::from_utf8_lossy(sig.name("Filter").unwrap_or(b"")), String::from_utf8_lossy(sig.name("SubFilter").unwrap_or(b""))).trim().to_string(),
                covers_whole,
                page,
            });
        }
    }
    // 글꼴
    let mut seen_fonts: HashSet<String> = HashSet::new();
    for p in pages.iter().take(500) {
        let res = f.dget(&p.dict, "Resources");
        let mut res_list = vec![res.clone()];
        if let Some(xo) = res.as_dict().map(|r| f.dget(r, "XObject")).and_then(|x| x.as_dict().cloned()) {
            for (_, v) in &xo.0 {
                if let Obj::Stream(s) = f.resolve(v) {
                    if s.dict.name("Subtype") == Some(b"Form") {
                        res_list.push(f.dget(&s.dict, "Resources"));
                    }
                }
            }
        }
        for r in res_list {
            let Some(r) = r.as_dict() else { continue };
            let Some(fonts) = f.dget(r, "Font").as_dict().cloned() else { continue };
            for (_, v) in &fonts.0 {
                let fd = f.resolve(v);
                let Some(fd) = fd.as_dict() else { continue };
                let name = String::from_utf8_lossy(fd.name("BaseFont").unwrap_or(b"(no name)")).into_owned();
                let kind = String::from_utf8_lossy(fd.name("Subtype").unwrap_or(b"")).into_owned();
                let key = format!("{name}/{kind}");
                if !seen_fonts.insert(key) {
                    continue;
                }
                let enc = match f.dget(fd, "Encoding") {
                    Obj::Name(n) => String::from_utf8_lossy(&n).into_owned(),
                    Obj::Dict(_) | Obj::Stream(_) => "사용자 지정".into(),
                    _ => String::new(),
                };
                let desc_holder = if kind == "Type0" { f.dget(fd, "DescendantFonts").as_array().and_then(|a| a.first()).map(|x| f.resolve(x)).unwrap_or(Obj::Null) } else { Obj::Dict(fd.clone()) };
                let desc = desc_holder.as_dict().map(|d| f.dget(d, "FontDescriptor")).unwrap_or(Obj::Null);
                let embedded = desc.as_dict().is_some_and(|d| d.has("FontFile") || d.has("FontFile2") || d.has("FontFile3")) || kind == "Type3";
                let subset = name.len() > 7 && name.as_bytes()[6] == b'+' && name[..6].chars().all(|c| c.is_ascii_uppercase());
                m.fonts.push(FontRow { name: if subset { name[7..].to_string() } else { name }, kind, encoding: enc, embedded, subset });
            }
        }
    }
    // 쪽 번호 매기기
    if let Some(pl) = f.dget(&root, "PageLabels").as_dict().cloned() {
        let mut nums_: Vec<Obj> = Vec::new();
        collect_nums(&f, &Obj::Dict(pl), &mut nums_, 0);
        for c in nums_.chunks(2) {
            let (Some(start), Some(d)) = (c[0].as_int(), c.get(1).map(|x| f.resolve(x))) else { continue };
            let Some(d) = d.as_dict() else { continue };
            m.page_labels.push(PageLabelOut {
                start: start as usize,
                style: String::from_utf8_lossy(d.name("S").unwrap_or(b"")).into_owned(),
                prefix: d.get("P").and_then(Obj::as_str).map(decode_text).unwrap_or_default(),
                first: d.get("St").and_then(Obj::as_int).unwrap_or(1) as u32,
            });
        }
    }
    let vp = f.dget(&root, "ViewerPreferences").as_dict().cloned().unwrap_or_default();
    let flag = |k: &str| vp.get(k) == Some(&Obj::Bool(true));
    m.view = ViewOut {
        page_layout: String::from_utf8_lossy(root.name("PageLayout").unwrap_or(b"")).into_owned(),
        page_mode: String::from_utf8_lossy(root.name("PageMode").unwrap_or(b"")).into_owned(),
        fit_window: flag("FitWindow"),
        center_window: flag("CenterWindow"),
        display_doc_title: flag("DisplayDocTitle"),
        hide_toolbar: flag("HideToolbar"),
        hide_menubar: flag("HideMenubar"),
    };
    Ok(m)
}

fn annots_of_file(f: &PdfFile, page: &Dict) -> Vec<u32> {
    match f.dget(page, "Annots") {
        Obj::Array(a) => a.iter().filter_map(|x| x.as_ref().map(|r| r.0)).collect(),
        _ => vec![],
    }
}

fn collect_nums(f: &PdfFile, node: &Obj, out: &mut Vec<Obj>, depth: usize) {
    if depth > 16 {
        return;
    }
    let d = f.resolve(node);
    let Some(d) = d.as_dict() else { return };
    if let Obj::Array(n) = f.dget(d, "Nums") {
        out.extend(n);
    }
    if let Obj::Array(k) = f.dget(d, "Kids") {
        for x in k {
            collect_nums(f, &x, out, depth + 1);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> PdfFile {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../test_file/sample.pdf");
        PdfFile::open(std::fs::read(path).unwrap(), "").unwrap()
    }

    fn reopen(bytes: Vec<u8>, pw: &str) -> PdfFile {
        PdfFile::open(bytes, pw).unwrap()
    }

    #[test]
    fn saves_unchanged_and_compact() {
        let base = sample();
        let out = apply(Some(&base), &[], &PdfEdits::default()).unwrap();
        assert_eq!(reopen(out, "").pages().len(), 1);
        let out = apply(Some(&base), &[], &PdfEdits { compact: true, ..Default::default() }).unwrap();
        let f = reopen(out, "");
        assert_eq!(f.pages().len(), 1);
        assert!(f.root_dict().unwrap().has("Outlines"));
    }

    #[test]
    fn rebuilds_pages_with_rotation_blank_and_duplicate() {
        let base = sample();
        let edits = PdfEdits {
            pages: Some(vec![
                PageSpec { src: 0, index: 0, rotate: 90, crop: None, size: None },
                PageSpec { src: -1, index: 0, rotate: 0, crop: None, size: Some([300.0, 400.0]) },
                PageSpec { src: 0, index: 0, rotate: 0, crop: Some([0.0, 0.0, 200.0, 200.0]), size: None },
            ]),
            ..Default::default()
        };
        let out = apply(Some(&base), &[], &edits).unwrap();
        let f = reopen(out, "");
        let p = f.pages();
        assert_eq!(p.len(), 3);
        assert_eq!(p[0].dict.get("Rotate"), Some(&Obj::Int(90)));
        assert_eq!(f.resolve(p[1].dict.get("MediaBox").unwrap()).as_numbers().unwrap(), vec![0.0, 0.0, 300.0, 400.0]);
        assert!(p[2].dict.has("CropBox"));
        assert!(!f.root_dict().unwrap().has("StructTreeRoot"));
    }

    #[test]
    fn adds_annotations_text_and_password() {
        let base = sample();
        let mk = |kind: &str| NewAnnot { kind: kind.into(), page: 0, rect: Some([100.0, 100.0, 300.0, 160.0]), quads: vec![100.0, 200.0, 200.0, 200.0, 100.0, 190.0, 200.0, 190.0], paths: vec![vec![10.0, 10.0, 20.0, 30.0, 40.0, 35.0]], points: vec![50.0, 50.0, 150.0, 80.0, 90.0, 120.0], text: "가나다 ABC".into(), contents: "메모".into(), ..Default::default() };
        let annots: Vec<NewAnnot> = ["highlight", "underline", "strikeout", "squiggly", "note", "freetext", "ink", "line", "square", "circle", "polygon", "polyline", "stamp", "caret", "redact"].iter().map(|k| mk(k)).collect();
        let edits = PdfEdits {
            annots,
            content: vec![ContentItem { kind: "text".into(), page: 0, x: 72.0, y: 72.0, lines: vec!["한글 추가".into()], size: 14.0, artifact: "Watermark".into(), ..Default::default() }],
            info: Some(DocInfo { title: "제목".into(), ..Default::default() }),
            security: Some(Security { user: "u".into(), owner: "o".into(), print: true, ..Default::default() }),
            ..Default::default()
        };
        let out = apply(Some(&base), &[], &edits).unwrap();
        assert!(PdfFile::open(out.clone(), "").is_err());
        let f = reopen(out, "u");
        let p = &f.pages()[0];
        let annots = f.dget(&p.dict, "Annots");
        assert!(annots.as_array().unwrap().len() >= 15);
        let info = f.dget(&f.trailer, "Info");
        assert_eq!(decode_text(info.as_dict().unwrap().get("Title").unwrap().as_str().unwrap()), "제목");
    }

    #[test]
    fn redaction_removes_text() {
        let base = sample();
        let before = content_text_len(&base, &base.pages()[0].dict);
        let mb = base.resolve(base.pages()[0].dict.get("MediaBox").unwrap()).as_numbers().unwrap();
        let edits = PdfEdits { redactions: vec![Redaction { page: 0, rects: vec![[mb[0], mb[1], mb[2], mb[3]]], fill: Some([0.0, 0.0, 0.0]), overlay: String::new() }], ..Default::default() };
        let out = apply(Some(&base), &[], &edits).unwrap();
        let f = reopen(out, "");
        let after = content_text_len(&f, &f.pages()[0].dict);
        assert!(after < before, "{after} < {before}");
    }

    fn content_text_len(f: &PdfFile, page: &Dict) -> usize {
        let store = Store::new(Some(f));
        let bytes = content_bytes(&store, page).unwrap();
        content::parse_ops(&bytes).iter().filter(|o| matches!(o.op.as_slice(), b"Tj" | b"TJ")).map(|o| match &o.args[0] {
            Obj::Str(s) => s.len(),
            Obj::Array(a) => a.iter().filter_map(Obj::as_str).map(|s| s.len()).sum(),
            _ => 0,
        }).sum()
    }

    #[test]
    fn new_document_with_fields_outline_and_merge() {
        let base = sample();
        let edits = PdfEdits {
            pages: Some(vec![PageSpec { src: -1, index: 0, rotate: 0, crop: None, size: Some([595.0, 842.0]) }, PageSpec { src: 1, index: 0, rotate: 0, crop: None, size: None }]),
            new_fields: vec![
                NewField { kind: "text".into(), name: "이름".into(), rect: [50.0, 700.0, 250.0, 720.0], value: "홍길동".into(), ..Default::default() },
                NewField { kind: "checkbox".into(), name: "동의".into(), rect: [50.0, 650.0, 65.0, 665.0], checked: true, ..Default::default() },
                NewField { kind: "radio".into(), name: "성별".into(), rect: [50.0, 600.0, 65.0, 615.0], export: "남".into(), ..Default::default() },
                NewField { kind: "radio".into(), name: "성별".into(), rect: [80.0, 600.0, 95.0, 615.0], export: "여".into(), checked: true, ..Default::default() },
                NewField { kind: "combo".into(), name: "도시".into(), rect: [50.0, 550.0, 200.0, 570.0], options: vec!["서울".into(), "부산".into()], value: "부산".into(), ..Default::default() },
                NewField { kind: "list".into(), name: "목록".into(), rect: [50.0, 450.0, 200.0, 530.0], options: vec!["가".into(), "나".into()], value: "나".into(), ..Default::default() },
            ],
            outline: Some(vec![OutlineItem { title: "첫 쪽".into(), page: Some(0), children: vec![OutlineItem { title: "둘째".into(), page: Some(1), ..Default::default() }], open: true, ..Default::default() }]),
            ..Default::default()
        };
        let out = apply(None, &[base], &edits).unwrap();
        let f = reopen(out, "");
        assert_eq!(f.pages().len(), 2);
        let root = f.root_dict().unwrap();
        let form = f.dget(&root, "AcroForm");
        assert_eq!(f.dget(form.as_dict().unwrap(), "Fields").as_array().unwrap().len(), 5);
        assert!(root.has("Outlines"));
    }
}

/// 실제 파일로 확인: E2E_PDF_IN · E2E_PDF_EDITS(JSON) · E2E_PDF_OUT
///   cargo test e2e_pdf_file -- --ignored
#[cfg(test)]
#[test]
#[ignore]
fn e2e_pdf_file() {
    let input = std::env::var("E2E_PDF_IN").ok();
    let edits: PdfEdits = serde_json::from_str(&std::fs::read_to_string(std::env::var("E2E_PDF_EDITS").unwrap()).unwrap()).unwrap();
    let pw = std::env::var("E2E_PDF_PW").unwrap_or_default();
    let bytes = save(input.as_deref().map(Path::new), &pw, &edits).unwrap();
    std::fs::write(std::env::var("E2E_PDF_OUT").unwrap(), &bytes).unwrap();
}

/// 폴더의 PDF 모두: 열기 → 그대로 · 줄여서 · 쪽 바꿔서 · 주석 · 암호로 저장 → 다시 열기
///   OMNIDOC_PDF_DIR=... OMNIDOC_PDF_OUT=... cargo test real_pdf_round_trip -- --ignored --nocapture
#[cfg(test)]
#[test]
#[ignore]
fn real_pdf_round_trip() {
    let dir = std::env::var("OMNIDOC_PDF_DIR").unwrap();
    let out_dir = std::env::var("OMNIDOC_PDF_OUT").unwrap();
    for e in std::fs::read_dir(&dir).unwrap().flatten() {
        let p = e.path();
        if p.extension().and_then(|x| x.to_str()).map(|x| x.to_ascii_lowercase()) != Some("pdf".into()) {
            continue;
        }
        let name = p.file_stem().unwrap().to_string_lossy().into_owned();
        let t = std::time::Instant::now();
        let base = match PdfFile::open(std::fs::read(&p).unwrap(), "") {
            Ok(b) => b,
            Err(e) => {
                println!("{name}: 열기 실패 {e}");
                continue;
            }
        };
        let n = base.pages().len();
        let cases: Vec<(&str, PdfEdits)> = vec![
            ("same", PdfEdits::default()),
            ("compact", PdfEdits { compact: true, ..Default::default() }),
            (
                "pages",
                PdfEdits {
                    pages: Some((0..n).rev().take(3).map(|i| PageSpec { src: 0, index: i, rotate: 90, crop: None, size: None }).chain([PageSpec { src: -1, index: 0, rotate: 0, crop: None, size: Some([595.0, 842.0]) }]).collect()),
                    ..Default::default()
                },
            ),
            (
                "annots",
                PdfEdits {
                    annots: vec![NewAnnot { kind: "freetext".into(), page: 0, rect: Some([50.0, 50.0, 300.0, 100.0]), text: "한글 글상자".into(), ..Default::default() }, NewAnnot { kind: "highlight".into(), page: 0, quads: vec![50.0, 200.0, 200.0, 200.0, 50.0, 190.0, 200.0, 190.0], ..Default::default() }],
                    redactions: vec![Redaction { page: 0, rects: vec![[0.0, 0.0, 200.0, 200.0]], fill: Some([0.0, 0.0, 0.0]), overlay: "가림".into() }],
                    ..Default::default()
                },
            ),
            ("secure", PdfEdits { security: Some(Security { user: "1234".into(), owner: "own".into(), print: true, ..Default::default() }), ..Default::default() }),
            ("secure128", PdfEdits { security: Some(Security { user: "1234".into(), owner: "own".into(), print: true, aes128: true, ..Default::default() }), ..Default::default() }),
        ];
        for (tag, edits) in cases {
            let bytes = apply(Some(&base), &[], &edits).unwrap();
            let pw = if tag.starts_with("secure") { "1234" } else { "" };
            let back = PdfFile::open(bytes.clone(), pw).unwrap();
            let want = if tag == "pages" { n.min(3) + 1 } else { n };
            assert_eq!(back.pages().len(), want, "{name} {tag}");
            assert!(!back.rebuilt, "{name} {tag}: 교차 참조가 깨짐");
            std::fs::write(format!("{out_dir}/{name}_{tag}.pdf"), &bytes).unwrap();
            println!("{name} {tag}: {}쪽 {}KB → {}KB", want, base.data.len() / 1024, bytes.len() / 1024);
        }
        println!("{name}: {:?}", t.elapsed());
    }
}

#[cfg(test)]
mod form_tests {
    use super::*;

    fn widgets(f: &PdfFile) -> Vec<(u32, String)> {
        let p = &f.pages()[0];
        f.dget(&p.dict, "Annots").as_array().unwrap().iter().filter_map(|r| {
            let n = r.as_ref()?.0;
            let d = f.resolve(r);
            let d = d.as_dict()?;
            let t = d.get("T").and_then(Obj::as_str).map(decode_text).or_else(|| f.dget(d, "Parent").as_dict().and_then(|p| p.get("T").and_then(Obj::as_str).map(decode_text)))?;
            Some((n, t))
        }).collect()
    }

    #[test]
    fn fills_existing_fields() {
        let base = {
            let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../test_file/sample.pdf");
            PdfFile::open(std::fs::read(path).unwrap(), "").unwrap()
        };
        let make = PdfEdits {
            new_fields: vec![
                NewField { kind: "text".into(), name: "이름".into(), rect: [50.0, 700.0, 250.0, 720.0], ..Default::default() },
                NewField { kind: "checkbox".into(), name: "동의".into(), rect: [50.0, 650.0, 65.0, 665.0], ..Default::default() },
                NewField { kind: "radio".into(), name: "성별".into(), rect: [50.0, 600.0, 65.0, 615.0], export: "남".into(), ..Default::default() },
                NewField { kind: "radio".into(), name: "성별".into(), rect: [80.0, 600.0, 95.0, 615.0], export: "여".into(), ..Default::default() },
                NewField { kind: "combo".into(), name: "도시".into(), rect: [50.0, 550.0, 200.0, 570.0], options: vec!["서울".into(), "부산".into()], ..Default::default() },
            ],
            ..Default::default()
        };
        let f1 = PdfFile::open(apply(Some(&base), &[], &make).unwrap(), "").unwrap();
        let w = widgets(&f1);
        let id = |name: &str, nth: usize| format!("{}R", w.iter().filter(|x| x.1 == name).nth(nth).unwrap().0);
        let fill = PdfEdits {
            fields: vec![
                FieldValue { id: id("이름", 0), value: serde_json::json!("김철수 Kim") },
                FieldValue { id: id("동의", 0), value: serde_json::json!(true) },
                FieldValue { id: id("성별", 1), value: serde_json::json!(true) },
                FieldValue { id: id("도시", 0), value: serde_json::json!(["부산"]) },
            ],
            ..Default::default()
        };
        let f2 = PdfFile::open(apply(Some(&f1), &[], &fill).unwrap(), "").unwrap();
        let get = |n: u32| f2.get(n).unwrap().as_dict().cloned().unwrap();
        let w2 = widgets(&f2);
        let num = |name: &str, nth: usize| w2.iter().filter(|x| x.1 == name).nth(nth).unwrap().0;
        assert_eq!(decode_text(get(num("이름", 0)).get("V").unwrap().as_str().unwrap()), "김철수 Kim");
        assert_eq!(get(num("동의", 0)).name("AS"), Some(&b"Yes"[..]));
        assert_eq!(get(num("성별", 1)).name("AS"), Some("여".as_bytes()));
        assert_eq!(get(num("성별", 0)).name("AS"), Some(&b"Off"[..]));
        assert_eq!(decode_text(get(num("도시", 0)).get("V").unwrap().as_str().unwrap()), "부산");
        // 지우기
        let rm = PdfEdits { remove_fields: vec![format!("{}R", num("이름", 0))], ..Default::default() };
        let f3 = PdfFile::open(apply(Some(&f2), &[], &rm).unwrap(), "").unwrap();
        assert!(!widgets(&f3).iter().any(|x| x.1 == "이름"));
        // 평면화
        let flat = PdfEdits { flatten: true, ..Default::default() };
        let f4 = PdfFile::open(apply(Some(&f2), &[], &flat).unwrap(), "").unwrap();
        assert!(f4.dget(&f4.pages()[0].dict, "Annots").as_array().is_none_or(|a| a.is_empty()));
        assert!(!f4.root_dict().unwrap().has("AcroForm"));
    }
}
