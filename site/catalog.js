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

  async function open({openModal, closeModal, ingest, expandedSubject = null}) {
    openModal('<div class="shared-catalog"><header class="shared-header"><h2 id="sharedTitle">Kho đề chung</h2>' +
      '<button type="button" class="btn shared-close" id="sharedClose" aria-label="Đóng kho đề"><span aria-hidden="true">×</span></button></header>' +
      '<div class="shared-list" id="sharedList" aria-busy="true"></div>' +
      '<p class="hint shared-status" id="sharedStatus" role="status">Đang tải danh sách…</p>' +
      '<footer class="shared-catalog-footer"><button type="button" class="btn primary" id="sharedContribute">＋ Góp đề</button></footer></div>');
    const list = document.querySelector("#sharedList");
    const status = document.querySelector("#sharedStatus");
    const close = document.querySelector("#sharedClose");
    close.onclick = closeModal;
    close.focus();
    const contribute = document.querySelector("#sharedContribute");
    contribute.onclick = async () => {
      contribute.disabled = true;
      try {
        const {openSubmission} = await import("./submission.js");
        if (!contribute.isConnected) return;
        const subject = list.querySelector("details[open]")?.dataset.subject ?? null;
        openSubmission({openModal,closeModal,back:() => open({openModal,closeModal,ingest,expandedSubject:subject})});
      } catch {
        if (!contribute.isConnected) return;
        contribute.disabled = false;
        status.textContent = "Chưa mở được biểu mẫu góp đề. Hãy thử lại.";
      }
    };
    const dialog = list.closest('[role="dialog"]');
    dialog?.setAttribute("aria-labelledby","sharedTitle");
    dialog?.parentElement.classList.add("catalog-layer");
    list.addEventListener("click",event=>{
      const summary = event.target.closest("summary");
      if (!summary || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
      event.preventDefault();
      const groups = [...list.children];
      const bounds = list.getBoundingClientRect();
      const before = groups.map(group=>group.getBoundingClientRect().top);
      for (const group of groups) {
        for (const animation of group.getAnimations()) if (animation.id === "shared-reorder") animation.cancel();
      }
      const section = summary.parentElement;
      section.open = !section.open;
      const after = groups.map(group=>group.getBoundingClientRect().top);
      groups.forEach((group,index)=>{
        const distance = before[index] - after[index];
        if (!distance || Math.min(before[index],after[index]) > bounds.bottom ||
          Math.max(before[index],after[index]) < bounds.top - 44) return;
        if (Math.abs(distance) > innerHeight) return;
        const animation = group.animate([{transform:`translateY(${distance}px)`},{transform:"none"}],
          {duration:160,easing:"cubic-bezier(.22,1,.36,1)"});
        animation.id = "shared-reorder";
      });
    });

    try {
      const [{quizzes,subjects},{SUBMIT_API_URL}] = await Promise.all([
        getManifest(true), import("./submit-config.js").catch(() => ({}))
      ]);
      if (!list.isConnected) return;
      const ids = new Set(subjects.map(item => item.id));
      const entries = new Map([...ids, ""].map(id => [id,[]]));
      for (const item of quizzes) {
        const entry = document.createElement("li");
        entry.className = "shared-deck";
        const button = document.createElement("button");
        button.className = "shared-open";
        button.type = "button";
        const copy = document.createElement("span");
        copy.className = "shared-deck-copy";
        const title = document.createElement("strong");
        title.textContent = item.title;
        const meta = document.createElement("span");
        meta.className = "shared-deck-meta";
        meta.textContent = item.count.toLocaleString("vi-VN") + " câu" +
          (typeof item.credit === "string" && item.credit ? " · Credit: " + item.credit : "");
        const arrow = document.createElement("span");
        arrow.className = "shared-arrow";
        arrow.setAttribute("aria-hidden","true");
        arrow.textContent = "→";
        copy.append(title,meta);
        button.append(copy,arrow);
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
        entry.append(button);
        if (SUBMIT_API_URL) {
          const report = document.createElement("button");
          report.type = "button";
          report.className = "shared-report";
          report.textContent = "Yêu cầu gỡ";
          report.setAttribute("aria-label","Yêu cầu gỡ " + item.title);
          report.onclick = () => {
            const expandedSubject = ids.has(item.subject) ? item.subject : "";
            reportQuiz(item,SUBMIT_API_URL,openModal,() => open({openModal,closeModal,ingest,expandedSubject}));
          };
          entry.append(report);
        }
        const subject = ids.has(item.subject) ? item.subject : "";
        entries.get(subject).push(entry);
      }
      const groups = [...subjects,{id:"",title:"Chưa phân loại"}];
      const output = [];
      for (const group of groups) {
        const decks = entries.get(group.id);
        if (!decks.length) continue;
        const section = document.createElement("details");
        section.className = "shared-group";
        section.dataset.subject = group.id;
        section.setAttribute("name","shared-subjects");
        section.open = expandedSubject === group.id;
        const heading = document.createElement("summary");
        const title = document.createElement("span");
        title.textContent = group.title;
        const count = document.createElement("small");
        count.textContent = decks.length.toLocaleString("vi-VN") + " file";
        heading.append(title,count);
        section.append(heading);
        const rows = document.createElement("ul");
        rows.className = "shared-decks";
        rows.append(...decks);
        section.append(rows);
        output.push(section);
      }
      list.replaceChildren(...output);
      list.scrollTop = 0;
      status.textContent = output.length ? "" : "Kho chung chưa có đề.";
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
