const $ = id => document.getElementById(id);
const editor = $("editor");
const form = $("edit-form");
const search = $("search");
const subjectFilter = $("subject-filter");
const visibility = $("visibility");
const tabs = [$("library-tab"),$("pending-tab")];
let library;
let pendingPage = 1;
let activeTab = 0;
let perform;
let pendingRead = 0;
let role;

function message(text, pull) {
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

function row(title, description, actions) {
  const item = document.createElement("div");
  item.className = "row";
  const heading = document.createElement("div");
  heading.className = "item-title";
  const strong = document.createElement("strong");
  strong.textContent = title;
  heading.append(strong);
  if (description) {
    const small = document.createElement("small");
    small.textContent = description;
    heading.append(small);
  }
  const tools = document.createElement("div");
  tools.className = "actions";
  tools.append(...actions);
  item.append(heading,tools);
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

function renderDecks() {
  if (!library) return;
  const names = new Map(library.subjects.map(subject => [subject.id,subject.title]));
  const match = searchKey(search.value);
  const decks = library.decks.filter(deck => {
    const subject = deck.subject || "";
    return (subjectFilter.value === "all" || subjectFilter.value === subject) &&
      (visibility.value === "all" || (visibility.value === "hidden") === deck.hidden) &&
      searchKey(deck.title + " " + deck.file).includes(match);
  });
  $("deck-list").replaceChildren(...decks.map(deck => row(deck.title,
    [deck.file,names.get(deck.subject) || "Chưa phân loại",deck.hidden ? "Đã ẩn" : ""].filter(Boolean).join(" · "),[
      ...(role === "admin" ? [button("Chuyển môn",() => chooseForDeck(deck))] : []),
      button(deck.hidden ? "Khôi phục" : "Ẩn",() => edit({
        title:deck.hidden ? "Khôi phục bộ đề" : "Ẩn bộ đề",
        note:deck.title,
        submit:() => propose({action:deck.hidden ? "restore" : "hide",file:deck.file})
      }))
    ])));
  if (!decks.length) $("deck-list").append(empty("Không có bộ đề phù hợp."));
}

function renderSubjects() {
  const previous = subjectFilter.value;
  subjectFilter.replaceChildren(new Option("Tất cả các môn","all"),new Option("Chưa phân loại",""),
    ...library.subjects.map(subject => new Option(subject.title,subject.id)));
  if ([...subjectFilter.options].some(option => option.value === previous) && subjectFilter.dataset.loaded) {
    subjectFilter.value = previous;
  }
  subjectFilter.dataset.loaded = "true";
  const items = library.subjects.map((subject,index) => {
    const up = button("Lên",() => changeOrder(subject,-1));
    const down = button("Xuống",() => changeOrder(subject,1));
    up.disabled = index === 0;
    down.disabled = index === library.subjects.length-1;
    up.setAttribute("aria-label",`Đưa môn ${subject.title} lên`);
    down.setAttribute("aria-label",`Đưa môn ${subject.title} xuống`);
    return row(subject.title,"",[up,down,button("Đổi tên",() => edit({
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
  renderSubjects();
  renderDecks();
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
    const deck = decks.get(report.file);
    const actions = [button("Đóng yêu cầu",() => refresh(async () => {
      await api("report-close",{id:report.id});
      await loadReports();
    }))];
    if (deck && !deck.hidden) actions.unshift(button(role === "admin" ? "Ẩn đề" : "Đề xuất ẩn đề",() => edit({
      title:"Ẩn bộ đề",note:`${deck.title} · ${report.reason}`,
      submit:() => propose({action:"hide",file:report.file})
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

function edit({title,note,subject,name,file = false,submit}) {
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
  form.elements.title.value = name || "";
  form.elements.title.required = name !== undefined;
  editor.showModal();
}

async function handle(error) {
  message(error.message);
  if (error.status === 401 || error.status === 403) {
    $("workspace").hidden = true;
    $("account").hidden = true;
    $("login").hidden = false;
  }
}

async function refresh(action) {
  message("Đang tải…");
  try {
    await action();
    message("");
  } catch (error) {
    await handle(error);
  }
}

async function showTab(index, focus = false) {
  activeTab = index;
  tabs.forEach((tab,i) => {
    tab.setAttribute("aria-selected",String(i === index));
    tab.tabIndex = i === index ? 0 : -1;
    $(tab.getAttribute("aria-controls")).hidden = i !== index;
  });
  if (focus) tabs[index].focus();
  if (index === 1) await refresh(() => Promise.all([loadPending(pendingPage),loadReports()]));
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
search.addEventListener("input",renderDecks);
subjectFilter.addEventListener("change",renderDecks);
visibility.addEventListener("change",renderDecks);
$("refresh-library").onclick = () => refresh(loadLibrary);
$("refresh-pending").onclick = () => refresh(async () => { await loadLibrary(); await Promise.all([loadPending(1),loadReports()]); });
$("previous").onclick = () => refresh(() => loadPending(pendingPage-1));
$("next").onclick = () => refresh(() => loadPending(pendingPage+1));
tabs.forEach((tab,index) => {
  tab.onclick = () => showTab(index);
  tab.addEventListener("keydown",event => {
    if (!["ArrowLeft","ArrowRight","Home","End"].includes(event.key)) return;
    event.preventDefault();
    showTab(event.key === "Home" ? 0 : event.key === "End" ? tabs.length-1 : 1-index,true);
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
  $("account").hidden = false;
  $("upload").hidden = role !== "admin";
  $("add-subject").hidden = role !== "admin";
  $("subjects").hidden = role !== "admin";
  $("save").textContent = role === "admin" ? "Lưu thay đổi" : "Tạo PR";
  await loadLibrary();
  $("workspace").hidden = false;
  message("");
} catch (error) {
  await handle(error);
  const login = new URL(location.href).searchParams.get("login");
  if (login === "denied") message("Tài khoản GitHub này chưa được cấp quyền quản lý kho đề.");
  if (login === "retry") message("Đăng nhập chưa hoàn tất. Hãy thử lại.");
}
