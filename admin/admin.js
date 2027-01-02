const $ = id => document.getElementById(id);
const editor = $("editor");
const form = $("edit-form");
const search = $("search");
const subjectFilter = $("subject-filter");
const visibility = $("visibility");
const tabs = [$("library-tab"),$("pending-tab"),$("trash-tab"),$("activity-tab")];
const titles = ["Quản lý kho đề","Chờ duyệt","Thùng rác","Nhật ký hoạt động"];
const selected = new Set();
let visibleFiles = [];
let trashFiles = [];
let activityPage = 1;
let activityRead = 0;
let activityData;
let previewRead = 0;
let library;
let pendingPage = 1;
let activeTab = 0;
let perform;
let pendingRead = 0;
let role;

function message(text, pull) {
  $("notice").hidden = !text && !pull;
  $("status").textContent = text;
  const link = $("result-link");
  link.hidden = !pull;
  if (pull) {
    link.href = pull.url;
    link.textContent = `Xem PR #${pull.number}`;
  }
}

async function api(path, data) {
  const options = {cache:"no-store"};
  if (data !== undefined) {
    options.method = "POST";
    options.headers = {"Content-Type":"application/json"};
    options.body = JSON.stringify(data);
  }
  const response = await fetch("/admin/api/" + path,options);
  if (response.status === 204) return null;
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error(body?.message || "Yêu cầu chưa hoàn tất. Hãy thử lại.");
    error.status = response.status;
    throw error;
  }
  return body;
}

function button(label, onClick) {
  const item = document.createElement("button");
  item.type = "button";
  item.textContent = label;
  item.addEventListener("click",onClick);
  return item;
}

function link(label, url) {
  const item = document.createElement("a");
  item.className = "button";
  item.href = url;
  item.target = "_blank";
  item.rel = "noopener noreferrer";
  item.textContent = label;
  return item;
}

function row(title, description, actions, badge, open) {
  const item = document.createElement("div");
  item.className = "row";
  const heading = document.createElement("div");
  heading.className = "item-title";
  const strong = open ? button(title,open) : document.createElement("strong");
  if (open) {
    strong.className = "deck-title-link";
    strong.title = "Xem nhanh bộ đề";
  }
  strong.textContent = title;
  heading.append(strong);
  let tag;
  if (badge) {
    tag = document.createElement("span");
    tag.className = "badge" + (badge.muted ? " is-hidden" : "");
    tag.textContent = badge.label;
    if (!badge.side) heading.append(tag);
  }
  if (description) {
    const small = document.createElement("small");
    small.textContent = description;
    heading.append(small);
  }
  const tools = document.createElement("div");
  tools.className = "actions";
  tools.append(...actions);
  item.append(heading,tools);
  if (badge?.side) {
    item.classList.add("deck-status-row");
    item.append(tag);
  }
  return item;
}

function empty(text) {
  const item = document.createElement("p");
  item.className = "empty";
  item.textContent = text;
  return item;
}

function searchKey(value) {
  return value.normalize("NFD").replace(/\p{M}/gu,"").toLowerCase().replace(/đ/g,"d").trim();
}

function selectDeck(item, deck) {
  const checkbox = document.createElement("input");
  checkbox.type = "checkbox";
  checkbox.className = "deck-check";
  checkbox.dataset.file = deck.file;
  checkbox.checked = selected.has(deck.file);
  checkbox.setAttribute("aria-label","Chọn " + deck.title);
  item.prepend(checkbox);
  item.classList.add("selectable");
  return item;
}

function selectionState() {
  const trash = activeTab === 2;
  const files = trash ? trashFiles : visibleFiles;
  const boxes = $(trash ? "trash-list" : "deck-list").querySelectorAll(".deck-check");
  const all = $(trash ? "select-trash" : "select-visible");
  const count = selected.size;
  all.disabled = !files.length || (trash && role !== "admin");
  all.checked = files.length > 0 && count === Math.min(files.length,100);
  all.indeterminate = count > 0 && (!all.checked || files.length > 100);
  $(trash ? "trash-bulk" : "library-bulk").classList.toggle("has-selection",count > 0);
  $("library-batch").hidden = trash || count === 0;
  $("bulk-restore").hidden = role !== "admin" || !trash || count === 0;
  $(trash ? "trash-count" : "selected-count").textContent = count ? `Đã chọn ${count}/100` : "";
  for (const box of boxes) {
    box.checked = selected.has(box.dataset.file);
    box.disabled = count >= 100 && !box.checked;
    box.parentElement.classList.toggle("is-selected",box.checked);
  }
  $("bulk-hide").disabled = !count;
  $("bulk-assign").disabled = !count;
  $("bulk-trash").disabled = !count;
  $("bulk-restore").disabled = !count;
}

function deckMetadata(deck, subject) {
  const count = Number.isSafeInteger(deck.count) ? deck.count.toLocaleString("vi-VN") + " câu" : "";
  const size = Number.isFinite(deck.size) ? (deck.size >= 1024 ** 2 ?
    (deck.size / 1024 ** 2).toLocaleString("vi-VN",{maximumFractionDigits:1}) + " MB" :
    Math.ceil(deck.size / 1024) + " KB") : "";
  return [subject,count,deck.credit && "Credit " + deck.credit,size,deck.file].filter(Boolean).join(" · ");
}

async function showDeckPreview(deck) {
  const dialog = $("deck-preview");
  const read = ++previewRead;
  $("preview-title").textContent = deck.title;
  $("preview-meta").textContent = "";
  $("preview-status").textContent = "Đang tải bản xem nhanh…";
  $("preview-questions").replaceChildren();
  const titleButton = $("edit-deck-title"), fileButton = $("edit-deck-file");
  titleButton.hidden = fileButton.hidden = role !== "admin";
  titleButton.onclick = () => {
    dialog.close();
    edit({title:"Đổi tên hiển thị",name:deck.displayTitle || "",nameLabel:"Tên trong kho đề",nameLimit:160,nameRequired:false,
      note:"Để trống để trở về tên trong JSON. Nội dung đề được giữ nguyên.",
      submit:() => propose({action:"deck-title",file:deck.file,title:form.elements.title.value})});
  };
  fileButton.onclick = () => {
    dialog.close();
    edit({title:"Đổi tên file JSON",name:deck.file,nameLabel:"Tên file mới",nameLimit:69,
      note:"Dùng chữ thường không dấu, số và dấu gạch ngang. Sau khi xuất bản, đường dẫn tải file sẽ đổi.",
      submit:() => propose({action:"deck-rename",file:deck.file,name:form.elements.title.value.trim()})});
  };
  dialog.showModal();
  try {
    const preview = await api("deck-preview?file=" + encodeURIComponent(deck.file));
    if (read !== previewRead || !dialog.open) return;
    $("preview-title").textContent = preview.title;
    $("preview-meta").textContent = deckMetadata({...deck,...preview},"");
    $("preview-status").textContent = preview.questions.length ? "Các câu đầu trong đề" : "Đề chưa có câu hỏi.";
    for (const question of preview.questions) {
      const item = document.createElement("li");
      item.textContent = question || "Câu không có phần chữ để xem nhanh.";
      $("preview-questions").append(item);
    }
  } catch (error) {
    if (read === previewRead && dialog.open) $("preview-status").textContent = error.message;
  }
}

function renderDecks() {
  if (!library) return;
  const names = new Map(library.subjects.map(subject => [subject.id,subject.title]));
  const match = searchKey(search.value);
  const decks = library.decks.filter(deck => {
    const subject = deck.subject || "";
    return !deck.deleted && (subjectFilter.value === "all" || subjectFilter.value === subject) &&
      (visibility.value === "all" || (visibility.value === "hidden") === (deck.hidden || deck.subjectHidden === true)) &&
      deck.searchText.includes(match);
  });
  const sort = $("deck-sort").value;
  decks.sort((a,b) => (sort === "title" ? 0 : (b[sort] ?? -1) - (a[sort] ?? -1)) ||
    a.title.localeCompare(b.title,"vi",{numeric:true}));
  visibleFiles = decks.map(deck => deck.file);
  $("deck-results").textContent = `${decks.length} bộ đề khớp bộ lọc`;
  $("deck-list").replaceChildren(...decks.map(deck => selectDeck(row(deck.title,
    deckMetadata(deck,names.get(deck.subject) || "Chưa phân loại"),[
      ...(role === "admin" ? [button("Chuyển môn",() => chooseForDeck(deck))] : []),
      button(deck.hidden ? "Bỏ ẩn riêng" : deck.subjectHidden ? "Ẩn riêng" : "Ẩn",() => edit({
        title:deck.hidden ? "Khôi phục hiển thị" : "Ẩn bộ đề",
        note:deck.title,
        submit:() => propose({action:deck.hidden ? "restore" : "hide",file:deck.file})
      }))
    ],{label:deck.hidden ? "Đã ẩn" : deck.subjectHidden ? "Môn đã ẩn" : "Công khai",muted:deck.hidden || deck.subjectHidden,side:true},() => showDeckPreview(deck)),deck)));
  if (!decks.length) $("deck-list").append(empty("Không có bộ đề phù hợp."));
  selectionState();
}

function renderTrash() {
  const decks = library.decks.filter(deck => deck.deleted);
  const names = new Map(library.subjects.map(subject => [subject.id,subject.title]));
  trashFiles = decks.map(deck => deck.file);
  const items = decks.map(deck => {
    const item = row(deck.title,deckMetadata(deck,deck.hidden || deck.subjectHidden ? "Sẽ về danh sách đã ẩn" : "Sẽ hiện trong kho"),
      role === "admin" ? [button("Khôi phục",() => edit({
        title:"Khôi phục bộ đề",note:deck.title,
        submit:() => propose({action:"restore-trash",files:[deck.file]})
      }))] : [],null,() => showDeckPreview(deck));
    return role === "admin" ? selectDeck(item,deck) : item;
  });
  $("trash-list").replaceChildren(...(items.length ? items : [empty("Thùng rác trống.")]));
  selectionState();
}

function bulk(action,title,subject) {
  const files = [...selected];
  if (!files.length) return;
  edit({title,subject,note:`${files.length} bộ đề đã chọn.`,
    submit:() => propose({action,files,...(subject === undefined ? {} : chosenSubject())})});
}

function bindSelection(list, all, files) {
  $(list).addEventListener("change",event => {
    const box = event.target.closest(".deck-check");
    if (!box) return;
    if (box.checked && selected.size < 100) selected.add(box.dataset.file);
    if (!box.checked) selected.delete(box.dataset.file);
    selectionState();
  });
  $(all).onchange = event => {
    selected.clear();
    if (event.target.checked) for (const file of files().slice(0,100)) selected.add(file);
    selectionState();
  };
}

async function loadActivity(page = 1) {
  const read = ++activityRead;
  const {changes,reports,more} = await api("activity?page=" + page);
  if (read !== activityRead) return;
  activityPage = page;
  activityData = {changes,reports,more};
  renderActivity();
}

function renderActivity() {
  if (!activityData) return;
  const {changes,reports,more} = activityData;
  const page = activityPage;
  const term = searchKey($("activity-filter").value);
  const status = $("activity-status").value;
  const labels = {open:"Đang mở",closed:"Đã đóng",merged:"Đã merge"};
  const filtered = changes.filter(change => (!status || status === change.status) &&
    searchKey([change.title,change.actor,change.number].join(" ")).includes(term));
  const rows = filtered.map(change => row(change.title,
    [change.actor || "Không rõ tài khoản",new Date(change.createdAt).toLocaleString("vi-VN")].join(" · "),
    [link(`PR #${change.number}`,change.url)],{label:labels[change.status] || "Chưa rõ",muted:change.status !== "merged"}));
  $("activity-list").replaceChildren(...(rows.length ? rows : [empty("Trang này không có thao tác phù hợp.")]));
  $("activity-pagination").hidden = page === 1 && !more;
  $("activity-prev").disabled = page === 1;
  $("activity-next").disabled = !more;
  $("activity-page").textContent = `Trang ${page}`;
  $("closed-heading").hidden = $("closed-list").hidden = page !== 1;
  const titles = new Map(library.decks.map(deck => [deck.file,deck.title]));
  const filteredReports = reports.filter(report => searchKey([report.closed_by,report.file,titles.get(library.aliases?.[report.file] || report.file)].join(" ")).includes(term));
  const closed = filteredReports.map(report => row("Đóng yêu cầu gỡ · " + (titles.get(report.file) || report.file),
    [report.closed_by,new Date(report.closed_at).toLocaleString("vi-VN")].join(" · "),[]));
  $("closed-list").replaceChildren(...(closed.length ? closed : [empty("Chưa có yêu cầu nào đã đóng.")]));
}

function renderSubjects() {
  const previous = subjectFilter.value;
  subjectFilter.replaceChildren(new Option("Tất cả các môn","all"),new Option("Chưa phân loại",""),
    ...library.subjects.map(subject => new Option(subject.title,subject.id)));
  if ([...subjectFilter.options].some(option => option.value === previous) && subjectFilter.dataset.loaded) {
    subjectFilter.value = previous;
  }
  subjectFilter.dataset.loaded = "true";
  const totals = new Map();
  for (const deck of library.decks) {
    if (!deck.deleted && deck.subject) totals.set(deck.subject,(totals.get(deck.subject) || 0) + 1);
  }
  const items = library.subjects.map((subject,index) => {
    const up = button("Lên",() => changeOrder(subject,-1));
    const down = button("Xuống",() => changeOrder(subject,1));
    up.disabled = index === 0;
    down.disabled = index === library.subjects.length-1;
    up.setAttribute("aria-label",`Đưa môn ${subject.title} lên`);
    down.setAttribute("aria-label",`Đưa môn ${subject.title} xuống`);
    const detail = (totals.get(subject.id) || 0) + " đề" + (subject.hidden ? " · Đã ẩn khỏi kho chung" : "");
    return row(subject.title,detail,[up,down,button(subject.hidden ? "Hiện môn" : "Ẩn môn",() => edit({
      title:subject.hidden ? "Hiện môn" : "Ẩn môn",
      note:subject.hidden ? "Các đề của môn sẽ hiện lại theo trạng thái riêng của mỗi đề." : "Toàn bộ đề của môn sẽ được ẩn khỏi kho chung.",
      submit:() => propose({action:subject.hidden ? "subject-show" : "subject-hide",subject:subject.id})
    })),button("Đổi tên",() => edit({
      title:"Đổi tên môn", name:subject.title,
      submit:() => propose({action:"subject-rename",subject:subject.id,title:form.elements.title.value})
    })),button("Xóa môn",() => edit({
      title:"Xóa môn",note:`Các đề của môn ${subject.title} sẽ chuyển về Chưa phân loại.`,
      submit:() => propose({action:"subject-delete",subject:subject.id})
    }))]);
  });
  $("subject-list").replaceChildren(...(items.length ? items : [empty("Chưa có môn học.")]));
}

async function loadLibrary() {
  library = await api("library");
  selected.clear();
  const counts = {public:0,hidden:0};
  for (const deck of library.decks) if (!deck.deleted) counts[deck.hidden || deck.subjectHidden ? "hidden" : "public"]++;
  $("count-public").textContent = counts.public;
  $("count-hidden").textContent = counts.hidden;
  $("count-subjects").textContent = library.subjects.length;
  for (const deck of library.decks) deck.searchText = searchKey([deck.title,deck.file,deck.credit].join(" "));
  renderSubjects();
  renderDecks();
  renderTrash();
}

async function loadPending(page) {
  const read = ++pendingRead;
  const pending = await api("pending?page=" + page);
  if (read !== pendingRead) return;
  pendingPage = page;
  const items = pending.pulls.map(pull => {
    const actions = [link("Xem thay đổi",pull.filesUrl),link("Mở PR",pull.url)];
    return row(pull.title,`PR #${pull.number} · ${pull.submission ? "Góp đề" : "Thay đổi kho đề"}`,actions);
  });
  $("pending-list").replaceChildren(...(items.length ? items : [empty("Trang này chưa có PR chờ duyệt.")]));
  $("pagination").hidden = page === 1 && !pending.more;
  $("previous").disabled = page === 1;
  $("next").disabled = !pending.more;
  $("page").textContent = `Trang ${page}`;
}

async function loadReports() {
  const {enabled,reports,more} = await api("reports");
  const decks = new Map(library.decks.map(item => [item.file,item]));
  const items = reports.map(report => {
    const deck = decks.get(library.aliases?.[report.file] || report.file);
    const actions = [button("Đóng yêu cầu",() => refresh(async () => {
      await api("report-close",{id:report.id});
      await loadReports();
    }))];
    if (deck && !deck.hidden && !deck.subjectHidden && !deck.deleted) actions.unshift(button(role === "admin" ? "Ẩn đề" : "Đề xuất ẩn đề",() => edit({
      title:"Ẩn bộ đề",note:`${deck.title} · ${report.reason}`,
      submit:() => propose({action:"hide",file:deck.file})
    })));
    const date = new Date(report.created_at).toLocaleString("vi-VN");
    return row(deck?.title || report.file,`${date} · ${report.reason}`,actions);
  });
  if (!items.length) items.push(empty(enabled ? "Chưa có yêu cầu gỡ đề." : "Chức năng yêu cầu gỡ chưa được bật."));
  if (more) items.push(empty("Có thêm yêu cầu. Đóng các yêu cầu đã xử lý để xem tiếp."));
  $("report-list").replaceChildren(...items);
}

function changeOrder(subject, direction) {
  edit({title:"Đổi thứ tự môn",note:subject.title,
    submit:() => propose({action:"subject-move",subject:subject.id,direction})});
}

function chooseForDeck(deck) {
  edit({title:"Chuyển môn cho bộ đề",note:deck.title,subject:deck.subject || "",
    submit:() => propose({action:"assign",file:deck.file,...chosenSubject()})});
}

function chosenSubject() {
  const selected = form.elements.subject.value;
  return selected === "$new" ? {newSubject:form.elements.title.value} : {subject:selected || null};
}

function propose(operation, endpoint = "propose") {
  return api(endpoint,{base:library.base,...operation});
}

function edit({title,note,subject,name,nameLabel="Tên môn",nameLimit=100,nameRequired=true,file = false,submit}) {
  perform = submit;
  form.reset();
  $("editor-error").hidden = true;
  $("editor-title").textContent = title;
  $("editor-note").hidden = !note;
  $("editor-note").textContent = note || "";
  $("quiz-file-label").hidden = !file;
  form.elements.quizFile.required = file;
  $("picker-label").hidden = subject === undefined;
  form.elements.subject.replaceChildren(new Option("Chưa phân loại",""),
    ...library.subjects.map(item => new Option(item.title,item.id)),new Option("+ Thêm môn mới…","$new"));
  form.elements.subject.value = subject || "";
  $("subject-title-label").hidden = name === undefined;
  $("editor-name-label").textContent = nameLabel;
  form.elements.title.maxLength = nameLimit;
  form.elements.title.value = name || "";
  form.elements.title.required = name !== undefined && nameRequired;
  editor.showModal();
}

async function handle(error) {
  message(error.message);
  if (error.status === 401 || error.status === 403) {
    $("workspace").hidden = true;
    tabs[0].parentElement.hidden = true;
    $("account").hidden = true;
    $("login").hidden = false;
  }
}

async function refresh(action) {
  const hasResult = !$("result-link").hidden;
  if (!hasResult) message("Đang tải…");
  try {
    await action();
    if (!hasResult && $("status").textContent === "Đang tải…") message("");
  } catch (error) {
    await handle(error);
  }
}

async function showTab(index, focus = false) {
  if (activeTab !== index) selected.clear();
  activeTab = index;
  $("page-title").textContent = titles[index];
  selectionState();
  tabs.forEach((tab,i) => {
    tab.setAttribute("aria-selected",String(i === index));
    tab.tabIndex = i === index ? 0 : -1;
    $(tab.getAttribute("aria-controls")).hidden = i !== index;
  });
  if (focus) tabs[index].focus();
  if (index === 1) await refresh(() => Promise.all([loadPending(pendingPage),loadReports()]));
  if (index === 3) await refresh(() => loadActivity());
}

form.elements.subject.addEventListener("change",() => {
  const adding = form.elements.subject.value === "$new";
  $("subject-title-label").hidden = !adding;
  form.elements.title.required = adding;
  if (adding) form.elements.title.focus();
});
form.addEventListener("submit",async event => {
  event.preventDefault();
  $("save").disabled = true;
  $("cancel").disabled = true;
  $("editor-error").hidden = true;
  try {
    const pull = await perform();
    editor.close();
    selected.clear();
    selectionState();
    message(pull.autoPublish ? `PR #${pull.number} đang kiểm định.` : `PR #${pull.number} chờ admin merge.`,pull);
    if (pull.autoPublish) followChange(pull);
    if (activeTab === 1) await loadPending(pendingPage);
  } catch (error) {
    if (!editor.open || error.status === 401 || error.status === 403) {
      editor.close();
      await handle(error);
    } else {
      $("editor-error").hidden = false;
      $("editor-error").textContent = error.message;
    }
  } finally {
    $("save").disabled = false;
    $("cancel").disabled = false;
  }
});

async function followChange(pull) {
  const resultLink = $("result-link");
  for (let attempt = 0; attempt < 20; attempt++) {
    await new Promise(resolve => setTimeout(resolve,8000));
    if (resultLink.hidden || resultLink.href !== pull.url) return;
    try {
      const {status} = await api(`changes/${pull.number}`);
      if (resultLink.hidden || resultLink.href !== pull.url) return;
      if (status === "merged") {
        message(`Đã merge PR #${pull.number}. Pages đang cập nhật kho công khai.`,pull);
        await loadLibrary();
        if (activeTab === 1) await loadPending(pendingPage);
        return;
      }
      if (status === "closed") {
        message(`PR #${pull.number} đã đóng.`,pull);
        return;
      }
    } catch {
      return;
    }
  }
  if (!resultLink.hidden && resultLink.href === pull.url) message(`PR #${pull.number} vẫn đang mở.`,pull);
}
editor.addEventListener("cancel",event => { if ($("save").disabled) event.preventDefault(); });
$("cancel").onclick = () => editor.close();
$("add-subject").onclick = () => edit({title:"Thêm môn",name:"",submit:() => propose({action:"subject-add",title:form.elements.title.value})});
$("upload").onclick = () => edit({title:"Thêm bộ đề",subject:"",file:true,submit:async () => {
  const file = form.elements.quizFile.files[0];
  if (!file || !/\.json$/i.test(file.name) || file.size > 20_000_000) throw new Error("Chọn file JSON tối đa 20 MB.");
  const quizJson = new TextDecoder("utf-8",{fatal:true}).decode(await file.arrayBuffer());
  return propose({quizJson,...chosenSubject()},"upload");
}});
function filterDecks() {
  selected.clear();
  renderDecks();
}
let searchFrame = 0;
search.addEventListener("input",() => {
  cancelAnimationFrame(searchFrame);
  searchFrame = requestAnimationFrame(filterDecks);
});
subjectFilter.addEventListener("change",filterDecks);
visibility.addEventListener("change",filterDecks);
$("deck-sort").addEventListener("change",renderDecks);
$("activity-filter").addEventListener("input",renderActivity);
$("activity-status").addEventListener("change",renderActivity);
bindSelection("deck-list","select-visible",() => visibleFiles);
bindSelection("trash-list","select-trash",() => trashFiles);
$("bulk-hide").onclick = () => bulk("bulk-hide","Ẩn các bộ đề đã chọn");
$("bulk-assign").onclick = () => bulk("bulk-assign","Chuyển môn cho các bộ đề đã chọn","");
$("bulk-trash").onclick = () => bulk("trash","Đưa các bộ đề đã chọn vào thùng rác");
$("bulk-restore").onclick = () => bulk("restore-trash","Khôi phục các bộ đề đã chọn");
$("refresh-trash").onclick = () => refresh(loadLibrary);
$("refresh-activity").onclick = () => refresh(() => loadActivity(activityPage));
$("activity-prev").onclick = () => refresh(() => loadActivity(activityPage-1));
$("activity-next").onclick = () => refresh(() => loadActivity(activityPage+1));
$("refresh-library").onclick = () => refresh(loadLibrary);
$("refresh-pending").onclick = () => refresh(async () => { await loadLibrary(); await Promise.all([loadPending(1),loadReports()]); });
$("previous").onclick = () => refresh(() => loadPending(pendingPage-1));
$("next").onclick = () => refresh(() => loadPending(pendingPage+1));
tabs.forEach((tab,index) => {
  tab.onclick = () => showTab(index);
  tab.addEventListener("keydown",event => {
    if (!["ArrowLeft","ArrowRight","Home","End"].includes(event.key)) return;
    event.preventDefault();
    showTab(event.key === "Home" ? 0 : event.key === "End" ? tabs.length-1 : (index + (event.key === "ArrowLeft" ? -1 : 1) + tabs.length) % tabs.length,true);
  });
});
$("logout").onclick = async () => {
  try { await api("logout",{}); location.replace("/admin"); }
  catch (error) { await handle(error); }
};

try {
  const user = await api("session");
  role = user.role;
  $("login-name").textContent = user.login;
  $("account-mark").textContent = user.login.slice(0,1).toUpperCase();
  $("account-role").textContent = role === "admin" ? "Quản trị viên" : "Staff";
  $("account").hidden = false;
  $("upload").hidden = role !== "admin";
  $("bulk-assign").hidden = $("bulk-trash").hidden = $("bulk-restore").hidden =
    $("trash-bulk").hidden = role !== "admin";
  $("add-subject").hidden = role !== "admin";
  $("subjects").hidden = role !== "admin";
  $("save").textContent = role === "admin" ? "Lưu thay đổi" : "Tạo PR";
  await loadLibrary();
  $("workspace").hidden = false;
  tabs[0].parentElement.hidden = false;
  message("");
} catch (error) {
  await handle(error);
  const login = new URL(location.href).searchParams.get("login");
  if (login === "denied") message("Tài khoản GitHub này chưa được cấp quyền quản lý kho đề.");
  if (login === "retry") message("Đăng nhập chưa hoàn tất. Hãy thử lại.");
}
