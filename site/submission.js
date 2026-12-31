import { MAX_QUIZ_BYTES, MAX_QUIZ_MB, QuizSizeError, parseQuiz, submissionFields } from "./quiz-schema.js";
import { SUBMIT_API_URL } from "./submit-config.js";

export function openSubmission({openModal,closeModal,back = closeModal}) {
  if (!SUBMIT_API_URL) {
    openModal('<h2>Nạp đề vào kho chung</h2><p>Tính năng gửi đề chưa được cấu hình.</p>' +
      '<div class="btns"><button class="btn primary" id="submitClose">Đóng</button></div>');
    document.querySelector("#submitClose").onclick = back;
    return;
  }

  openModal(`<div class="quiz-submission">
    <header class="shared-header">
      <h2 id="submitHeading">Nạp đề vào kho chung</h2>
      <button type="button" class="btn shared-close" id="submitClose" aria-label="Đóng biểu mẫu"><span aria-hidden="true">×</span></button>
    </header>
    <form id="quizSubmitForm" class="quiz-submit-form" aria-labelledby="submitHeading">
      <div class="quiz-submit-body">
        <div class="quiz-submit-fields">
          <label>Tên đề<input name="quizTitle" required maxlength="160" placeholder="Tự điền từ JSON"></label>
          <label>Môn học<select name="suggestedSubject"><option value="">Chưa phân loại</option><option value="$new">+ Thêm môn mới…</option></select></label>
          <label class="quiz-submit-new-subject" id="newSubjectField" hidden>Tên môn mới<input name="newSubjectName" maxlength="100" placeholder="Ví dụ: Toán rời rạc"></label>
          <label>Credit người gửi<input name="contributor" required maxlength="80" autocomplete="name" placeholder="Tên hoặc biệt danh"></label>
          <label>Mã nộp đề<input name="submissionPin" type="password" maxlength="128" pattern="[A-Za-z0-9_\\-]{6,128}" placeholder="Nếu nhóm yêu cầu"></label>
        </div>
        <div class="quiz-submit-source">
          <div class="quiz-format"><span id="quizFileLabel">File JSON</span><a href="./quiz-mau.json" download>Tải JSON mẫu</a></div>
          <input class="quiz-submit-file" id="quizFile" type="file" name="quizFile" accept=".json,application/json" aria-labelledby="quizFileLabel" aria-describedby="quizFileName">
          <label class="quiz-submit-picker" for="quizFile"><span>Chọn tệp</span><span id="quizFileName">Chưa chọn tệp</span></label>
        </div>
        <details class="quiz-submit-paste">
          <summary id="quizPasteLabel">Hoặc dán JSON</summary>
          <textarea name="quizJson" id="quizJson" rows="5" spellcheck="false" aria-labelledby="quizPasteLabel"></textarea>
        </details>
        <div class="quiz-format quiz-downloads">
          <a href="./tn.md" download>Hướng dẫn tạo đề (.md)</a>
          <a href="./check_quiz.py" download>Kiểm tra JSON (.py)</a>
        </div>
        <p class="hint">Tối đa ${MAX_QUIZ_MB} MB. Tên đề và credit sẽ công khai khi đề qua kiểm định.</p>
      </div>
      <footer class="quiz-submit-footer">
        <p id="submitStatus" class="hint" role="status"></p>
        <button type="submit" class="btn primary" id="submitSend" disabled>Gửi vào kho chung</button>
      </footer>
    </form>
  </div>`);

  const form=document.querySelector("#quizSubmitForm");
  const fileInput=form.elements.quizFile;
  const fileName=form.querySelector("#quizFileName");
  const jsonInput=form.elements.quizJson;
  const status=form.querySelector("#submitStatus");
  const send=form.querySelector("#submitSend");
  const pinInput=form.elements.submissionPin;
  const titleInput=form.elements.quizTitle;
  const contributor=form.elements.contributor;
  const subjectPicker=form.elements.suggestedSubject;
  const newSubjectName=form.elements.newSubjectName;
  const newSubjectField=form.querySelector("#newSubjectField");
  const fields=[titleInput,contributor,fileInput,jsonInput,pinInput,subjectPicker,newSubjectName];
  let checked=null, loading=false, sending=false, sent=false, selection=0;
  let changedTitle=false;
  const close=document.querySelector("#submitClose");
  close.onclick=back;
  if (back !== closeModal) close.setAttribute("aria-label","Quay lại kho đề");
  form.closest('[role="dialog"]')?.setAttribute("aria-labelledby","submitHeading");
  close.focus();
  SharedQuizCatalog.getManifest().then(({subjects})=>{
    if (!form.isConnected || !subjects.length) return;
    const addNew=subjectPicker.options[subjectPicker.options.length-1];
    for (const subject of subjects) {
      const option=new Option(subject.title,subject.id);
      if (subject.proposed === true) option.dataset.proposed="true";
      subjectPicker.add(option,addNew);
    }
  }).catch(()=>{});
  subjectPicker.addEventListener("change",()=>{
    const adding=subjectPicker.value==="$new";
    newSubjectField.hidden=!adding;
    newSubjectName.required=adding;
    if (adding) newSubjectName.focus();
    refresh();
  });
  newSubjectName.addEventListener("input",refresh);

  let parsed;
  let parseError;
  function refresh() {
    checked=null;
    if (loading || sending || sent) { send.disabled=true; return; }
    try {
      if (!parsed && !parseError) {
        try { parsed=parseQuiz(jsonInput.value); }
        catch (error) { parseError=error; }
      }
      if (parseError) throw parseError;
      const quiz=parsed;
      if (!changedTitle) titleInput.value=quiz.quiz.title.trim().slice(0,160);
      const quizTitle=titleInput.value.trim();
      if (!quizTitle || /[\p{Cc}\p{Cf}]/u.test(quizTitle)) throw new Error("Tên đề không hợp lệ.");
      const option=subjectPicker.selectedOptions[0];
      const subjectName=option.value==="$new" ? newSubjectName.value : option.textContent;
      if (option.value==="$new" && !subjectName.trim()) throw new Error("Hãy nhập tên môn mới.");
      const meta=submissionFields({subjectName,subjectCode:"",contributor:contributor.value});
      checked={quizJson:quiz.json,quizTitle,...meta};
      if (option.value==="$new" || option.dataset.proposed) checked.newSubject=true;
      else if (option.value) checked.suggestedSubject=option.value;
      status.textContent=quiz.quiz.questions.length.toLocaleString("vi-VN") + " câu hợp lệ, có thể gửi.";
    } catch (error) {
      status.textContent=error.message;
    }
    send.disabled=!checked;
  }

  titleInput.addEventListener("input",()=>{changedTitle=true;refresh();});
  contributor.addEventListener("input",refresh);
  jsonInput.addEventListener("input",()=>{
    ++selection;
    parsed=parseError=null;
    loading=false;
    fileInput.value="";
    fileName.textContent="Chưa chọn tệp";
    refresh();
  });
  fileInput.addEventListener("change",async()=>{
    const file=fileInput.files[0];
    if (!file) return;
    fileName.textContent=file.name;
    const current=++selection;
    jsonInput.value="";
    parsed=parseError=null;
    checked=null;
    send.disabled=true;
    loading=true;
    status.textContent="Đang đọc file…";
    try {
      if (!/\.json$/i.test(file.name)) throw new Error("Chọn file có đuôi .json.");
      if (file.size > MAX_QUIZ_BYTES) throw new QuizSizeError();
      let raw;
      try { raw=new TextDecoder("utf-8",{fatal:true}).decode(await file.arrayBuffer()); }
      catch { throw new Error("Không đọc được file. Hãy lưu JSON dưới dạng UTF-8."); }
      if (form.isConnected && current===selection) {
        jsonInput.value=raw;
        loading=false;
        refresh();
      }
    } catch (error) {
      if (form.isConnected && current===selection) {
        loading=false;
        status.textContent=error.message;
      }
    }
  });

  form.addEventListener("submit",async event=>{
    event.preventDefault();
    if (!checked || loading || sending || sent) return;
    sending=true;
    send.disabled=true;
    fields.forEach(input=>{input.disabled=true;});
    status.textContent="Đang gửi đề…";
    try {
      const headers={"Content-Type":"application/json"};
      if (pinInput.value) headers.Authorization="Bearer " + pinInput.value;
      const response=await fetch(SUBMIT_API_URL,{
        method:"POST", headers, body:JSON.stringify(checked),
        credentials:"omit", redirect:"error"
      });
      const result=await response.json().catch(()=>null);
      if (!response.ok) {
        throw new Error(result?.message || "Chưa gửi được đề. Hãy thử lại.");
      }
      if (result?.ok!==true || !Number.isSafeInteger(result.pullRequestNumber) || result.pullRequestNumber<=0) {
        throw new Error("Máy chủ không trả số hiệu Pull Request hợp lệ.");
      }
      sent=true;
      pinInput.value="";
      status.textContent="Đã gửi đề. Mã theo dõi PR #" + result.pullRequestNumber + ". Đề sẽ vào kho sau khi qua kiểm định.";
    } catch (error) {
      status.textContent=error.message;
    } finally {
      sending=false;
      if (!sent) {
        send.disabled=!checked;
        fields.forEach(input=>{input.disabled=false;});
      }
    }
  });
}
