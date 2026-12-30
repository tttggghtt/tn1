import { MAX_QUIZ_BYTES, MAX_QUIZ_MB, QuizSizeError, parseQuiz, submissionFields } from "./quiz-schema.js";
import { SUBMIT_API_URL } from "./submit-config.js";

export function openSubmission({openModal,closeModal}) {
  if (!SUBMIT_API_URL) {
    openModal('<h2>Nạp đề vào kho chung</h2><p>Tính năng gửi đề chưa được cấu hình.</p>' +
      '<div class="btns"><button class="btn primary" id="submitClose">Đóng</button></div>');
    document.querySelector("#submitClose").onclick = closeModal;
    return;
  }

  openModal('<h2 id="submitHeading">Nạp đề vào kho chung</h2>' +
    '<form id="quizSubmitForm" aria-labelledby="submitHeading">' +
    '<div class="row"><label>Tên đề <input name="quizTitle" required maxlength="160"></label>' +
    '<label>Môn học <select name="suggestedSubject"><option value="">Chưa phân loại</option></select></label></div>' +
    '<p><label>Credit người gửi <input name="contributor" required maxlength="80" autocomplete="name" placeholder="Tên hoặc biệt danh của bạn"></label></p>' +
    '<p><label>Mã nộp đề <input name="submissionPin" type="password" maxlength="128" pattern="[A-Za-z0-9_\\-]{6,128}" placeholder="Nếu nhóm yêu cầu"></label></p>' +
    '<p><label>File JSON <input type="file" name="quizFile" accept=".json,application/json"></label></p>' +
    '<p><label for="quizJson">Hoặc dán JSON</label></p><textarea name="quizJson" id="quizJson" rows="7" spellcheck="false"></textarea>' +
    '<p class="hint">Dung lượng tối đa ' + MAX_QUIZ_MB + ' MB. Tên đề và credit sẽ công khai khi đề qua kiểm định.</p>' +
    '<p id="submitStatus" class="hint" role="status" aria-live="polite"></p>' +
    '<div class="btns"><button type="button" class="btn" id="submitClose">Đóng</button>' +
    '<button type="submit" class="btn primary" id="submitSend" disabled>Gửi vào kho chung</button></div></form>');

  const form=document.querySelector("#quizSubmitForm");
  const fileInput=form.elements.quizFile;
  const jsonInput=form.elements.quizJson;
  const status=form.querySelector("#submitStatus");
  const send=form.querySelector("#submitSend");
  const pinInput=form.elements.submissionPin;
  const titleInput=form.elements.quizTitle;
  const contributor=form.elements.contributor;
  const subjectPicker=form.elements.suggestedSubject;
  const fields=[titleInput,contributor,fileInput,jsonInput,pinInput,subjectPicker];
  let checked=null, loading=false, sending=false, sent=false, selection=0;
  let changedTitle=false;
  form.querySelector("#submitClose").onclick=closeModal;
  SharedQuizCatalog.getManifest().then(({subjects})=>{
    if (!form.isConnected || !subjects.length) return;
    for (const subject of subjects) subjectPicker.add(new Option(subject.title,subject.id));
  }).catch(()=>{});
  subjectPicker.addEventListener("change",refresh);

  function refresh() {
    checked=null;
    if (loading || sending || sent) { send.disabled=true; return; }
    try {
      const quiz=parseQuiz(jsonInput.value);
      if (!changedTitle) titleInput.value=quiz.quiz.title.trim().slice(0,160);
      const quizTitle=titleInput.value.trim();
      if (!quizTitle || /[\p{Cc}\p{Cf}]/u.test(quizTitle)) throw new Error("Tên đề không hợp lệ.");
      const meta=submissionFields({subjectName:subjectPicker.selectedOptions[0].textContent,subjectCode:"",contributor:contributor.value});
      checked={quizJson:quiz.json,quizTitle,...meta,...(subjectPicker.value ? {suggestedSubject:subjectPicker.value} : {})};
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
    loading=false;
    fileInput.value="";
    refresh();
  });
  fileInput.addEventListener("change",async()=>{
    const file=fileInput.files[0];
    if (!file) return;
    const current=++selection;
    jsonInput.value="";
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
