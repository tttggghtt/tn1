import { MAX_REQUEST_BYTES, MAX_QUIZ_BYTES, QUIZ_SIZE_MESSAGE, SUBJECT_ID, QuizSizeError, byteLength, parseQuiz, submissionFields } from "../site/quiz-schema.js";
import { GitHubError, gitHubClient, validRepository } from "./github.js";
import { handleAdmin } from "./admin.js";
import { createReport } from "./reports.js";
import { countLearners } from "./presence.js";

class RequestError extends Error {
  constructor(status,message) {
    super(message);
    this.status=status;
  }
}
function respond(status,data,origin) {
  const headers=new Headers({"Cache-Control":"no-store","Vary":"Origin"});
  if (origin) headers.set("Access-Control-Allow-Origin",origin);
  if (data!==null) headers.set("Content-Type","application/json; charset=utf-8");
  if (status===405) headers.set("Allow","POST, OPTIONS");
  if (status===429) headers.set("Retry-After","60");
  return new Response(data===null?null:JSON.stringify(data),{status,headers});
}

async function limitedJson(request, maxBytes = MAX_REQUEST_BYTES) {
  const contentLength=request.headers.get("Content-Length");
  if (contentLength && Number(contentLength)>maxBytes) {
    throw new RequestError(413,QUIZ_SIZE_MESSAGE);
  }
  if (!request.body) throw new RequestError(400,"Thiếu nội dung gửi.");
  const reader=request.body.getReader();
  const decoder=new TextDecoder("utf-8",{fatal:true});
  let size=0,text="";
  try {
    while (true) {
      const {value,done}=await reader.read();
      if (done) break;
      size+=value.byteLength;
      if (size>maxBytes) {
        reader.cancel().catch(()=>{});
        throw new RequestError(413,QUIZ_SIZE_MESSAGE);
      }
      text+=decoder.decode(value,{stream:true});
    }
    text+=decoder.decode();
    return JSON.parse(text);
  } catch (error) {
    if (error instanceof RequestError) throw error;
    throw new RequestError(400,"Nội dung gửi phải là JSON UTF-8.");
  } finally {
    reader.releaseLock();
  }
}

function slug(value) {
  return value.toLowerCase().normalize("NFD").replace(/\p{M}/gu,"").replace(/đ/g,"d")
    .replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"").slice(0,40).replace(/-$/,"") || "de-thi";
}

const submissionStem = /^[a-z0-9][a-z0-9-]{0,39}-[a-f0-9]{16}$/;
const pinPattern = /^[a-zA-Z0-9_-]{6,128}$/;

async function checkPin(request, pin) {
  if (pin === undefined) return;
  if (typeof pin !== "string" || !pinPattern.test(pin)) {
    throw new RequestError(503,"Mã nộp đề chưa được cấu hình đúng.");
  }
  const supplied = request.headers.get("Authorization")?.match(/^Bearer ([a-zA-Z0-9_-]{6,128})$/i)?.[1];
  if (supplied) {
    const encoder = new TextEncoder();
    const [actual, expected] = await Promise.all([supplied,pin].map(value =>
      crypto.subtle.digest("SHA-256",encoder.encode(value))
    ));
    if (crypto.subtle.timingSafeEqual(actual,expected)) return;
  }
  throw new RequestError(403,"Thiếu hoặc sai mã nộp đề.");
}

function base64(text) {
  const bytes=new TextEncoder().encode(text);
  if (typeof bytes.toBase64==="function") return bytes.toBase64();
  const chunks=[];
  for (let i=0;i<bytes.length;i+=0x4000) {
    chunks.push(String.fromCharCode(...bytes.subarray(i,i+0x4000)));
  }
  return btoa(chunks.join(""));
}

async function sendToGitHub(env,fields,quizJson,count) {
  const repository=env.GITHUB_REPOSITORY;
  if (!validRepository(repository) || typeof env.GITHUB_TOKEN!=="string" || !env.GITHUB_TOKEN) {
    throw new RequestError(503,"Kho nhận đề chưa được cấu hình.");
  }
  const digest=new Uint8Array(await crypto.subtle.digest(
    "SHA-256",new TextEncoder().encode(JSON.stringify([fields,quizJson]))
  ));
  const suffix=Array.from(digest.subarray(0,8),n=>n.toString(16).padStart(2,"0")).join("");
  const filename=slug(fields.subjectCode || fields.subjectName)+"-"+suffix;
  if (!submissionStem.test(filename)) throw new Error("Invalid submission filename.");
  const branch="quiz-submission/"+filename;
  const file="quiz-bank/"+filename+".json";
  const github=gitHubClient(repository,env.GITHUB_TOKEN);
  const main=await github("/git/ref/heads/main");
  if (!/^[0-9a-f]{40,64}$/i.test(main?.object?.sha||"")) throw new Error("Missing main head.");
  function prNumber(number) {
    if (!Number.isSafeInteger(number)||number<=0) throw new Error("Missing pull request number.");
    return number;
  }
  async function existingPr() {
    const head=repository.split("/")[0]+":"+branch;
    const search=new URLSearchParams({head,base:"main",state:"all",per_page:"1"});
    const matches=await github("/pulls?"+search);
    return matches.length ? prNumber(matches[0].number) : null;
  }
  try {
    await github("/git/refs","POST",{ref:"refs/heads/"+branch,sha:main.object.sha});
  } catch (error) {
    if (!(error instanceof GitHubError)||error.status!==422) throw error;
    const number=await existingPr();
    if (number!==null) return number;
    throw new RequestError(409,"Một yêu cầu giống hệt đang được xử lý. Thử lại sau.");
  }

  const cleanBranch=()=>github("/git/refs/heads/"+branch,"DELETE").catch(()=>{});
  let opening=false;
  try {
    await github("/contents/"+file,"PUT",{
      message:"Add quiz "+filename,
      content:base64(quizJson),
      branch
    });
    opening=true;
    const subject=fields.subjectCode ? fields.subjectName+" ("+fields.subjectCode+")" : fields.subjectName;
    const body=[
      "Đề được gửi từ web và sẽ tự xuất bản nếu kiểm định thành công.",
      "",
      "    Môn: "+subject,
      ...(fields.suggestedSubject ? ["    Môn đề xuất: " + fields.suggestedSubject] : []),
      "    Người đóng góp (tự khai): "+fields.contributor,
      "    Số câu: "+count,
      "    File: "+file
    ].join("\n");
    const pull=await github("/pulls","POST",{
      title:"[Góp đề] "+subject.replace(/@/g,"＠"),
      head:branch,base:"main",body
    });
    return prNumber(pull?.number);
  } catch (error) {
    if (opening || (error instanceof GitHubError && error.status===422)) {
      const number=await existingPr().catch(()=>null);
      if (number!==null) {
        if (!opening) await cleanBranch();
        return number;
      }
    }
    // Keep the ref when PR creation could have succeeded but its response was lost.
    if (!opening || (error instanceof GitHubError && error.status>=400 && error.status<500 &&
        error.status!==429 && error.status!==422)) await cleanBranch();
    throw error;
  }
}

export default {
  async fetch(request,env) {
    const path = new URL(request.url).pathname;
    if (path === "/admin" || path.startsWith("/admin/")) return handleAdmin(request,env,limitedJson);
    const origin=request.headers.get("Origin");
    if (!origin || origin!==env.ALLOWED_ORIGIN) return respond(403,{message:"Website không được phép gửi đề."});
    if (path!=="/submit" && path!=="/report" && path!=="/presence") return respond(404,{message:"Không tìm thấy đường gửi đề."},origin);
    if (request.method==="OPTIONS") {
      const response=respond(204,null,origin);
      response.headers.set("Access-Control-Allow-Methods","POST, OPTIONS");
      response.headers.set("Access-Control-Allow-Headers","Content-Type, Authorization");
      response.headers.set("Access-Control-Max-Age","600");
      return response;
    }
    if (request.method!=="POST") return respond(405,{message:"Chỉ nhận POST."},origin);
    if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("Content-Type")||"")) {
      return respond(415,{message:"Cần Content-Type application/json."},origin);
    }
    try {
      if (path === "/presence") {
        if (!env.QUIZ_REPORTS || !env.PRESENCE_RATE_LIMIT) return respond(503,{message:"Bộ đếm chưa được bật."},origin);
        const ip=request.headers.get("CF-Connecting-IP")||"unknown";
        if (!(await env.PRESENCE_RATE_LIMIT.limit({key:ip})).success) return respond(429,{message:"Vui lòng thử lại sau."},origin);
        const payload=await limitedJson(request,256);
        if (!payload || typeof payload!=="object" || Array.isArray(payload)) return respond(400,{message:"Yêu cầu không hợp lệ."},origin);
        const count=await countLearners(env.QUIZ_REPORTS,payload.id);
        return count===null ? respond(400,{message:"Yêu cầu không hợp lệ."},origin) : respond(200,{count},origin);
      }
      if (!env.SUBMIT_RATE_LIMIT) throw new RequestError(503,"Kho nhận đề chưa được cấu hình.");
      const ip=request.headers.get("CF-Connecting-IP")||"unknown";
      if (!(await env.SUBMIT_RATE_LIMIT.limit({key:path === "/report" ? "report:" + ip : ip})).success) {
        throw new RequestError(429,"Bạn đã gửi quá nhiều yêu cầu. Thử lại sau một phút.");
      }
      if (path === "/report") {
        const report = await createReport(env,await limitedJson(request,4096));
        return respond(report.status,report.data,origin);
      }
      await checkPin(request,env.SUBMISSION_PIN);
      const payload=await limitedJson(request);
      let fields,parsed,quizJson;
      try {
        fields=submissionFields(payload);
        if (typeof payload.suggestedSubject === "string" && SUBJECT_ID.test(payload.suggestedSubject)) {
          fields.suggestedSubject=payload.suggestedSubject;
        }
        parsed=parseQuiz(payload.quizJson);
        const quizTitle = payload.quizTitle === undefined ? parsed.quiz.title : payload.quizTitle;
        if (typeof quizTitle !== "string" || !quizTitle.trim() || quizTitle.length > 160 || /[\p{Cc}\p{Cf}]/u.test(quizTitle)) {
          throw new Error("Tên đề phải có từ 1 đến 160 ký tự.");
        }
        const quiz={...parsed.quiz,title:quizTitle.trim(),credit:fields.contributor};
        if (fields.suggestedSubject) quiz.subject=fields.suggestedSubject;
        else delete quiz.subject;
        delete quiz.subjectTitle;
        if (payload.newSubject === true && !fields.suggestedSubject) {
          if (/[\p{Cs}]/u.test(fields.subjectName)) throw new Error("Tên môn không hợp lệ.");
          quiz.subjectTitle=fields.subjectName;
        }
        quizJson=JSON.stringify(quiz);
        if (byteLength(quizJson)>MAX_QUIZ_BYTES) throw new QuizSizeError();
      } catch (error) {
        if (error instanceof QuizSizeError) throw new RequestError(413,error.message);
        throw new RequestError(422,error.message);
      }
      const pullRequestNumber=await sendToGitHub(env,fields,quizJson,parsed.quiz.questions.length);
      return respond(201,{ok:true,pullRequestNumber},origin);
    } catch (error) {
      if (error instanceof RequestError) return respond(error.status,{message:error.message},origin);
      console.error("Quiz submission failed",error.name,error.status||"");
      if (path === "/presence") return respond(502,{message:"Chưa tải được số người đang học."},origin);
      return respond(502,{message:path === "/report" ? "Chưa gửi được yêu cầu gỡ. Vui lòng thử lại sau." :
        "Chưa gửi được bộ đề. Vui lòng thử lại sau."},origin);
    }
  }
};
