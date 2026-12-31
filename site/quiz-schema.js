export const MAX_QUIZ_MB = 20;
export const MAX_QUIZ_BYTES = MAX_QUIZ_MB * 1_000_000;
export const QUIZ_SIZE_MESSAGE = "File JSON không được vượt quá " + MAX_QUIZ_MB + " MB.";

export class QuizSizeError extends Error {
  constructor() {
    super(QUIZ_SIZE_MESSAGE);
  }
}
export const MAX_QUESTIONS = 3000;
export const MAX_REQUEST_BYTES = 2 * MAX_QUIZ_BYTES + 4096;
const encoder = new TextEncoder();
const required = ["question","level","blocks","answers","reason"];
const optional = ["kind","group","correct","caseSensitive","numericTolerance","lockOrder","hint","source"];
const placeholder = /THAY_BANG|TOAN_BO_CHUOI|\bPLACEHOLDER\b|\[\s*(?:ảnh|hình)(?![\p{L}\d_])[^\]]*\](?!\()/iu;
const assetId = /^[A-Za-z0-9_-]{1,64}$/;
export const SUBJECT_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const imageUri = /^data:image\/(png|jpeg|webp|svg\+xml);base64,([A-Za-z0-9+/]+={0,2})$/;
const own = (o, k) => Object.hasOwn(o, k);
const object = v => v !== null && typeof v === "object" && !Array.isArray(v);
const text = v => typeof v === "string" && v.trim().length > 0;
const fail = message => { throw new Error(message); };

export function byteLength(value) {
  return encoder.encode(value).length;
}

function validateImage(value, where) {
  const m = typeof value === "string" && imageUri.exec(value);
  if (!m || m[2].length % 4 !== 0) fail(where + ": cần ảnh PNG, JPEG, WebP hoặc SVG nhúng Base64.");
  const sig = {png:"iVBORw0KGgo", jpeg:"/9j/", webp:"UklGR"}[m[1]];
  if (sig && !m[2].startsWith(sig)) fail(where + ": dữ liệu ảnh không khớp định dạng.");
}

function hasLabels(answers) {
  const labels = answers.map(s => /^\s*([A-Za-z]|\d+)([.)])\s+\S/.exec(s));
  if (labels.some(x => !x || x[2] !== labels[0]?.[2])) return false;
  return labels.every((x,i) => x[1].toUpperCase() === String.fromCharCode(65+i)) ||
    labels.every((x,i) => x[1] === String(i+1));
}

export function parseQuiz(raw) {
  if (typeof raw !== "string" || !raw.trim()) fail("Chọn file .json hoặc dán JSON.");
  if (byteLength(raw) > MAX_QUIZ_BYTES) throw new QuizSizeError();
  const json = raw.trim().replace(/^\uFEFF/, "");
  let quiz;
  try { quiz = JSON.parse(json); }
  catch { fail("JSON không hợp lệ. Kiểm tra dấu ngoặc và dấu phẩy."); }
  if (!object(quiz) || !text(quiz.title) || !Array.isArray(quiz.questions) ||
      !quiz.questions.length || quiz.questions.length > MAX_QUESTIONS ||
      Object.keys(quiz).some(k => !["title","questions","assets","subject","subjectTitle","credit"].includes(k))) {
    fail("Cần title và questions chứa từ 1 đến 3.000 câu. assets là trường tùy chọn.");
  }
  if (own(quiz,"subject") && (typeof quiz.subject !== "string" || !SUBJECT_ID.test(quiz.subject))) fail("Mã môn trong đề không hợp lệ.");
  if (own(quiz,"subjectTitle") && (!text(quiz.subjectTitle) || quiz.subjectTitle.length > 100 || /[\p{Cc}\p{Cf}\p{Cs}]/u.test(quiz.subjectTitle))) fail("Tên môn trong đề không hợp lệ.");
  if (own(quiz,"credit") && (!text(quiz.credit) || quiz.credit.length > 80 || /[\p{Cc}\p{Cf}]/u.test(quiz.credit))) fail("Credit trong đề không hợp lệ.");
  const assets = own(quiz,"assets") ? quiz.assets : {};
  if (!object(assets)) fail("assets phải là một đối tượng.");
  for (const [id,v] of Object.entries(assets)) {
    if (!assetId.test(id)) fail("Có mã ảnh trong assets không hợp lệ.");
    validateImage(v,"Ảnh " + id);
  }

  quiz.questions.forEach((q,index) => {
    const check = (ok,msg) => { if (!ok) fail("Câu " + (index+1) + " · " + msg); };
    check(object(q) && required.every(k=>own(q,k)) &&
      Object.keys(q).every(k=>required.includes(k)||optional.includes(k)), "thiếu hoặc thừa trường.");
    check(["question","reason","group","hint","source"].every(k=>!own(q,k)||text(q[k])),
      "các trường văn bản phải là chuỗi không rỗng.");
    check([1,2,3].includes(q.level), "level phải là 1, 2 hoặc 3.");
    check(!own(q,"lockOrder") || typeof q.lockOrder === "boolean", "lockOrder phải là boolean.");
    const kind = own(q,"kind") ? q.kind : "single";
    check(["single","multiple","fill"].includes(kind), "kind không hợp lệ.");
    check(Array.isArray(q.answers) && q.answers.length >= (kind==="fill" ? 1 : 2) && q.answers.every(text),
      "answers phải là mảng các chuỗi không rỗng.");
    check(new Set(q.answers.map(s=>s.trim())).size===q.answers.length,"phương án bị trùng.");
    if (kind === "fill") {
      check(!own(q,"correct") && ["caseSensitive","numericTolerance"].every(k=>!own(q,k)||typeof q[k]==="boolean"),
        "câu điền đáp án không có correct; tùy chọn chấm phải là boolean.");
    } else {
      const ids = kind === "single" ? [q.correct] : q.correct;
      check(!own(q,"caseSensitive") && !own(q,"numericTolerance") && Array.isArray(ids) && ids.length &&
        ids.every((v,i)=>Number.isInteger(v)&&v>=0&&v<q.answers.length&&(i===0||v>ids[i-1])),
        "correct phải là chỉ số hợp lệ; câu nhiều đáp án dùng mảng chỉ số tăng dần.");
      check(!hasLabels(q.answers),"bỏ tiền tố A., B. hoặc 1), 2) khỏi phương án.");
    }
    check(Array.isArray(q.blocks),"blocks phải là mảng, có thể để [].");
    const fields=[q.question,q.reason,q.group||"",q.hint||"",q.source||"",...q.answers];
    for (const b of q.blocks) {
      check(object(b) && ["img","code","text","table"].includes(b.k) && text(b.v) &&
        Object.keys(b).every(k=>k==="k"||k==="v"||(k==="lang"&&b.k==="code"&&text(b.lang))),
        "block không hợp lệ.");
      if (b.k==="img") {
        if (b.v.startsWith("@asset:")) check(own(assets,b.v.slice(7)), "thiếu ảnh được tham chiếu.");
        else validateImage(b.v, "Câu " + (index+1));
      } else {
        check(b.k!=="code"||!/^\s*(?:~~~|\x60\x60\x60)/m.test(b.v),"bỏ hàng rào Markdown trong block code.");
        fields.push(b.v,b.lang||"");
      }
    }
    check(!fields.some(s=>placeholder.test(s)),"còn nội dung giữ chỗ.");
  });
  return {json, quiz};
}

export function submissionFields(value) {
  if (!object(value)) fail("Dữ liệu gửi không hợp lệ.");
  function field(key, label, max, requiredField = true) {
    const item = value[key];
    if (typeof item !== "string" || item.length > max ||
        (requiredField && !item.trim()) || /[\p{Cc}\p{Cf}]/u.test(item)) {
      fail(label + " không hợp lệ.");
    }
    return item.trim();
  }
  const subjectName = field("subjectName","Tên môn",100);
  const subjectCode = field("subjectCode","Mã môn",30,false);
  if (subjectCode && !/^[\p{L}\p{N}_.-]+$/u.test(subjectCode)) fail("Mã môn chỉ dùng chữ, số, dấu chấm, - hoặc _.");
  const contributor = field("contributor","Tên người đóng góp",80);
  return {subjectName,subjectCode,contributor};
}
