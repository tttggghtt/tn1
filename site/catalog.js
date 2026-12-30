"use strict";

const SharedQuizCatalog = (() => {
  const bank = new URL("./quiz-bank/", document.baseURI);
  const validFile = /^[a-z0-9][a-z0-9_-]{0,63}\.json$/;
  const validSubject = /^[a-z0-9][a-z0-9-]{0,63}$/;
  let manifest;

  async function getManifest(refresh = false) {
    if (!manifest || refresh) {
      manifest = (async () => {
        const response = await fetch(new URL("catalog.json", bank), {cache:"no-cache"});
        if (!response.ok) throw new Error("Không tải được danh sách đề.");
        const data = await response.json();
        const subjects = data.subjects ?? [];
        if (!Array.isArray(subjects) || !subjects.every(item => item && typeof item.id === "string" &&
            validSubject.test(item.id) && typeof item.title === "string" && item.title.trim())) {
          throw new Error("Danh mục môn học không hợp lệ.");
        }
        if (!Array.isArray(data.quizzes) || !data.quizzes.every(item =>
          item && typeof item.file === "string" && validFile.test(item.file) &&
          typeof item.title === "string" && item.title.trim() &&
          Number.isSafeInteger(item.count) && item.count > 0 &&
          typeof item.revision === "string" && /^[a-f0-9]{16}$/.test(item.revision)
        )) throw new Error("Danh sách đề không hợp lệ.");
        return {...data,subjects};
      })().catch(error => { manifest = undefined; throw error; });
    }
    return manifest;
  }

  async function open({openModal, closeModal, ingest}) {
    openModal('<h2>Kho đề chung</h2><label id="sharedFilter" hidden>Môn học <select id="sharedSubject"></select></label>' +
      '<div id="sharedList" aria-busy="true"></div>' +
      '<p class="hint" id="sharedStatus" role="status">Đang tải danh sách…</p>' +
      '<div class="btns"><button type="button" class="btn" id="sharedClose">Đóng</button></div>');
    const list = document.querySelector("#sharedList");
    const status = document.querySelector("#sharedStatus");
    document.querySelector("#sharedClose").onclick = closeModal;

    try {
      const {quizzes,subjects} = await getManifest(true);
      if (!list.isConnected) return;
      const picker = document.querySelector("#sharedSubject");
      const ids = new Set(subjects.map(item => item.id));
      picker.add(new Option("Tất cả các môn","$all"));
      for (const item of subjects) picker.add(new Option(item.title,item.id));
      picker.add(new Option("Chưa phân loại",""));
      document.querySelector("#sharedFilter").hidden = !subjects.length;
      const config = import("./submit-config.js").catch(() => ({}));
      const entries = new Map([...ids, ""].map(id => [id,[]]));
      for (const item of quizzes) {
        const entry = document.createElement("div");
        entry.className = "row";
        const button = document.createElement("button");
        button.className = "btn";
        button.type = "button";
        button.textContent = item.title;
        const count = document.createElement("span");
        count.className = "hint";
        count.textContent = item.count.toLocaleString("vi-VN") + " câu" +
          (typeof item.credit === "string" && item.credit ? " · Credit: " + item.credit : "");
        button.onclick = async () => {
          const controls = [...list.querySelectorAll("button")];
          for (const control of controls) control.disabled = true;
          status.textContent = "Đang tải " + item.title + "…";
          try {
            const url = new URL(item.file, bank);
            url.searchParams.set("v", item.revision);
            const response = await fetch(url);
            if (!response.ok) throw new Error("Không tải được file đề. Hãy thử lại.");
            const text = await response.text();
            const quiz = JSON.parse(text);
            if (!Array.isArray(quiz.questions) || quiz.questions.length !== item.count) {
              manifest = undefined;
              throw new Error("Kho vừa cập nhật. Đóng kho rồi mở lại.");
            }
            if (list.isConnected) await ingest([{name:item.file, text:()=>text}]);
          } catch (error) {
            if (list.isConnected) status.textContent = error.message;
          } finally {
            for (const control of controls) control.disabled = false;
          }
        };
        entry.append(button, count);
        config.then(({SUBMIT_API_URL})=>{
          if (!SUBMIT_API_URL) return;
          const report = document.createElement("button");
          report.type = "button";
          report.className = "btn";
          report.textContent = "Yêu cầu gỡ";
          report.onclick = () => reportQuiz(item,SUBMIT_API_URL,openModal,() => open({openModal,closeModal,ingest}));
          entry.append(report);
        });
        const subject = ids.has(item.subject) ? item.subject : "";
        entries.get(subject).push(entry);
      }
      function render() {
        const selection = picker.value;
        const groups = [...subjects,{id:"",title:"Chưa phân loại"}];
        const output = [];
        for (const group of groups) {
          if (selection !== "$all" && selection !== group.id) continue;
          const decks = entries.get(group.id);
          if (!decks.length) continue;
          if (subjects.length) {
            const heading = document.createElement("h3");
            heading.textContent = group.title;
            output.push(heading);
          }
          output.push(...decks);
        }
        list.replaceChildren(...output);
        status.textContent = output.length ? "Chọn bộ đề để nạp vào tủ." : "Chưa có đề trong mục này.";
      }
      picker.addEventListener("change",render);
      render();
    } catch (error) {
      if (list.isConnected) status.textContent = error.message;
    } finally {
      if (list.isConnected) list.setAttribute("aria-busy", "false");
    }
  }

  function reportQuiz(item, endpoint, openModal, back) {
    openModal('<h2>Yêu cầu gỡ đề</h2><p id="reportTitle"></p><form id="reportForm">' +
      '<p><label for="reportReason">Lý do</label></p><textarea id="reportReason" rows="5" maxlength="800" required></textarea>' +
      '<p class="hint">Lý do chỉ hiển thị cho người quản lý kho đề.</p>' +
      '<p id="reportStatus" class="hint" role="status"></p><div class="btns">' +
      '<button class="btn" type="button" id="reportBack">Quay lại kho đề</button>' +
      '<button class="btn primary" id="reportSend" type="submit">Gửi yêu cầu</button></div></form>');
    document.querySelector("#reportTitle").textContent = item.title;
    const form = document.querySelector("#reportForm");
    const reason = form.querySelector("#reportReason");
    const status = form.querySelector("#reportStatus");
    const submit = form.querySelector("#reportSend");
    form.querySelector("#reportBack").onclick = back;
    form.addEventListener("submit",async event => {
      event.preventDefault();
      if (!reason.value.trim()) { status.textContent = "Hãy nhập lý do yêu cầu gỡ."; return; }
      submit.disabled = true;
      reason.disabled = true;
      status.textContent = "Đang gửi…";
      try {
        const response = await fetch(new URL("/report",endpoint),{
          method:"POST",headers:{"Content-Type":"application/json"},credentials:"omit",redirect:"error",
          body:JSON.stringify({file:item.file,reason:reason.value})
        });
        const result = await response.json();
        if (!response.ok || result?.ok !== true) throw new Error(result?.message || "Chưa gửi được yêu cầu.");
        status.textContent = "Đã gửi yêu cầu gỡ cho người quản lý kho đề.";
      } catch (error) {
        status.textContent = error.message;
        submit.disabled = false;
        reason.disabled = false;
      }
    });
  }

  return {open,getManifest};
})();
