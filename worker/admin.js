import { MAX_QUIZ_BYTES, MAX_REQUEST_BYTES, QuizSizeError, parseQuiz } from "../site/quiz-schema.js";
import { AdminError, adminHeaders, beginLogin, finishLogin, endSession, requireSession } from "./admin-auth.js";
import { GitHubError, gitHubClient, validRepository } from "./github.js";
import { QUIZ_FILE, publishedQuizzes, openReports, closeReport, closedReports } from "./reports.js";

const settingsPath = "quiz-library.json";
const subjectId = /^[a-z0-9][a-z0-9-]{0,63}$/;
const submissionBranch = /^quiz-submission\/([a-z0-9][a-z0-9-]{0,39}-[a-f0-9]{16})$/;
const adminBranch = /^quiz-admin(?:-auto)?\/[a-f0-9-]{36}$/;
const sha = /^[a-f0-9]{40}$/;
const maxSettingsBytes = 700_000;
const encoder = new TextEncoder();
const assets = new Map([["/admin","/index.html"],["/admin/","/index.html"],
  ["/admin/admin.js","/admin.js"],["/admin/admin.css","/admin.css"]]);

function json(status, data) {
  const headers = adminHeaders();
  headers.set("Content-Type","application/json; charset=utf-8");
  return new Response(JSON.stringify(data),{status,headers});
}

function configured(env) {
  return /^https:\/\/[^/?#]+$/.test(env.ADMIN_ORIGIN || "") &&
    validRepository(env.GITHUB_REPOSITORY) && !!env.GITHUB_TOKEN && !!env.GITHUB_OAUTH_CLIENT_ID &&
    !!env.GITHUB_OAUTH_CLIENT_SECRET && (env.ADMIN_SESSION_SECRET?.length || 0) >= 32 &&
    /^\s*\d+(?:[,\s]+\d+)*\s*$/.test(env.ADMIN_GITHUB_IDS || "");
}

function requireFile(file) {
  if (typeof file !== "string" || file === "catalog.json" || !QUIZ_FILE.test(file)) {
    throw new AdminError(422,"Tên file đề không hợp lệ.");
  }
  return file;
}

function textTitle(value) {
  const title = typeof value === "string" ? value.trim().normalize("NFC") : "";
  if (!title || title.length > 100 || /[\p{Cc}\p{Cf}]/u.test(title)) throw new AdminError(422,"Tên môn phải có từ 1 đến 100 ký tự.");
  return title;
}

function settingsText(settings) {
  const result = JSON.stringify(settings,null,2) + "\n";
  if (encoder.encode(result).length > maxSettingsBytes) throw new AdminError(422,"Danh mục đã vượt kích thước hỗ trợ.");
  return result;
}

async function readSettings(github, ref) {
  const response = await github(`/contents/${settingsPath}?ref=${ref}`).catch(error => {
    if (error instanceof GitHubError && error.status === 404) return null;
    throw error;
  });
  if (!response) return {subjects:[],decks:{}};
  if (response.type !== "file" || response.size > maxSettingsBytes || response.encoding !== "base64") {
    throw new AdminError(422,"File cấu hình kho đề không hợp lệ.");
  }
  const data = JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Uint8Array.from(atob(response.content),c => c.charCodeAt(0))));
  if (!Array.isArray(data?.subjects) || !data.decks || typeof data.decks !== "object" || Array.isArray(data.decks)) {
    throw new AdminError(422,"File cấu hình kho đề không hợp lệ.");
  }
  if (data.aliases !== undefined && (!data.aliases || typeof data.aliases !== "object" || Array.isArray(data.aliases))) {
    throw new AdminError(422,"Danh sách tên file cũ không hợp lệ.");
  }
  return data;
}

async function mainVersion(github) {
  const ref = await github("/git/ref/heads/main");
  if (!sha.test(ref.object?.sha || "")) throw new Error("Invalid main ref");
  const main = ref.object.sha;
  const [settings,commit] = await Promise.all([readSettings(github,main), github("/git/commits/" + main)]);
  if (!sha.test(commit.tree?.sha || "")) throw new Error("Invalid main tree");
  return {main,tree:commit.tree.sha,settings};
}

async function bankFiles(github, treeSha) {
  const root = await github("/git/trees/" + treeSha);
  const directory = root.tree.find(item => item.path === "quiz-bank");
  if (!directory) return [];
  if (directory.type !== "tree" || !sha.test(directory.sha)) throw new Error("Invalid quiz-bank tree");
  const bank = await github("/git/trees/" + directory.sha);
  if (bank.truncated) throw new AdminError(422,"Danh mục GitHub quá lớn để tải đầy đủ.");
  return bank.tree.filter(item => item.type === "blob" && ["100644","100755"].includes(item.mode) &&
    item.path !== "catalog.json" && QUIZ_FILE.test(item.path));
}

async function quizPreview(github, file) {
  const {tree,settings} = await mainVersion(github);
  const item = (await bankFiles(github,tree)).find(entry => entry.path === file);
  if (!item || !sha.test(item.sha)) throw new AdminError(404,"Không tìm thấy bộ đề.");
  if (item.size > MAX_QUIZ_BYTES) throw new AdminError(422,"Tệp đề quá lớn để xem nhanh.");
  const blob = await github("/git/blobs/" + item.sha);
  if (blob.encoding !== "base64" || !Number.isSafeInteger(blob.size) || blob.size > MAX_QUIZ_BYTES) {
    throw new AdminError(422,"Không đọc được tệp đề.");
  }
  const binary = atob(blob.content);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const quiz = JSON.parse(new TextDecoder().decode(bytes));
  if (!Array.isArray(quiz?.questions)) throw new AdminError(422,"Tệp thiếu danh sách câu hỏi.");
  const clip = (value, limit) => typeof value === "string" ? value.slice(0,limit) : "";
  return {
    title:settings.decks[file]?.title || clip(quiz.title,160) || file,credit:clip(quiz.credit,80),count:quiz.questions.length,
    questions:quiz.questions.slice(0,3).map(question => clip(question?.question,800))
  };
}

function baseEntry(path, value) {
  return {path,mode:"100644",type:"blob",content:value};
}

function prResult(repository, number) {
  if (!Number.isSafeInteger(number) || number <= 0) throw new Error("Invalid pull request number");
  const url = `https://github.com/${repository}/pull/${number}`;
  return {number,url,filesUrl:url + "/files"};
}

async function commitTree(github, tree, paths, parents, message) {
  const updated = await github("/git/trees","POST",{base_tree:tree,tree:paths});
  if (!sha.test(updated.sha || "")) throw new Error("Invalid new tree");
  const commit = await github("/git/commits","POST",{message,tree:updated.sha,parents});
  if (!sha.test(commit.sha || "")) throw new Error("Invalid new commit");
  return commit.sha;
}

function selectSubject(settings, form) {
  if (form.newSubject) {
    const title = textTitle(form.newSubject);
    const existing = settings.subjects.find(subject => subject.title.toLowerCase() === title.toLowerCase());
    if (existing) return existing.id;
    const id = "mon-" + crypto.randomUUID();
    settings.subjects.push({id,title});
    return id;
  }
  if (form.subject === null || form.subject === "") return null;
  if (typeof form.subject !== "string" || !subjectId.test(form.subject) || !settings.subjects.some(item => item.id === form.subject)) {
    throw new AdminError(422,"Môn đã đổi hoặc không còn tồn tại. Hãy tải lại danh sách.");
  }
  return form.subject;
}

function assign(settings, file, subject, hidden = false) {
  const record = {...settings.decks[file],hidden};
  if (subject === undefined) delete record.subject;
  else record.subject = subject;
  settings.decks[file] = record;
}

function sameRepository(pull, repository) {
  return pull.base?.ref === "main" && pull.base?.repo?.full_name?.toLowerCase() === repository.toLowerCase() &&
    pull.head?.repo?.full_name?.toLowerCase() === repository.toLowerCase();
}

async function pending(github, repository, url) {
  const page = Number(url.searchParams.get("page") || 1);
  if (!Number.isSafeInteger(page) || page < 1 || page > 1000) throw new AdminError(422,"Trang PR không hợp lệ.");
  const results = await github(`/pulls?state=open&base=main&sort=created&direction=desc&per_page=100&page=${page}`);
  const pulls = results.filter(pull => sameRepository(pull,repository) &&
    (submissionBranch.test(pull.head.ref) || adminBranch.test(pull.head.ref))).map(pull => {
      const match = submissionBranch.exec(pull.head.ref);
      return {...prResult(repository,pull.number),title:pull.title,submission:!!match};
    });
  return {pulls,more:results.length === 100 && page < 1000};
}

async function activity(github, env, url) {
  const page = Number(url.searchParams.get("page") || 1);
  if (!Number.isSafeInteger(page) || page < 1 || page > 1000) throw new AdminError(422,"Trang nhật ký không hợp lệ.");
  const [pulls,reports] = await Promise.all([
    github(`/pulls?state=all&base=main&sort=created&direction=desc&per_page=50&page=${page}`),
    page === 1 ? closedReports(env) : []
  ]);
  const changes = pulls.filter(pull => sameRepository(pull,env.GITHUB_REPOSITORY) && adminBranch.test(pull.head.ref))
    .map(pull => ({
      ...prResult(env.GITHUB_REPOSITORY,pull.number),
      title:pull.title,createdAt:pull.created_at,
      actor:/^Thay đổi do ([a-z0-9-]{1,39}) đề xuất từ trang quản trị kho đề\.$/i.exec(pull.body || "")?.[1],
      status:pull.merged_at ? "merged" : pull.state
    }));
  return {changes,reports,more:pulls.length === 50 && page < 1000};
}

async function propose(github, env, form, user) {
  const version = await mainVersion(github);
  if (version.main !== form.base) throw new AdminError(409,"Kho đề vừa thay đổi. Hãy tải lại trước khi sửa.");
  const settings = version.settings;
  const original = settingsText(settings);
  const paths = [];
  const action = form.action;
  let title;
  if (action === "upload") {
    let quiz;
    try { quiz = parseQuiz(form.quizJson); }
    catch (error) { throw new AdminError(error instanceof QuizSizeError ? 413 : 422,error.message); }
    const file = "de-" + crypto.randomUUID() + ".json";
    assign(settings,file,selectSubject(settings,form));
    paths.push(baseEntry("quiz-bank/" + file,quiz.json));
    title = "Thêm bộ đề " + file;
  } else if (["bulk-assign","bulk-hide","trash","restore-trash"].includes(action)) {
    if (!Array.isArray(form.files) || !form.files.length || form.files.length > 100) {
      throw new AdminError(422,"Chọn từ 1 đến 100 bộ đề.");
    }
    const files = [...new Set(form.files.map(requireFile))];
    const known = new Set((await bankFiles(github,version.tree)).map(item => item.path));
    for (const file of files) {
      if (!known.has(file)) throw new AdminError(404,"Có bộ đề không còn tồn tại. Hãy tải lại.");
      const deleted = settings.decks[file]?.deleted === true;
      if (deleted !== (action === "restore-trash")) {
        throw new AdminError(409,"Có bộ đề đã đổi trạng thái. Hãy tải lại.");
      }
    }
    const subject = action === "bulk-assign" ? selectSubject(settings,form) : undefined;
    for (const file of files) {
      const record = {...(settings.decks[file] || {hidden:false})};
      if (action === "bulk-assign") record.subject = subject;
      if (action === "bulk-hide") record.hidden = true;
      if (action === "trash") record.deleted = true;
      if (action === "restore-trash") delete record.deleted;
      settings.decks[file] = record;
    }
    const labels = {"bulk-assign":"Chuyển môn","bulk-hide":"Ẩn","trash":"Chuyển vào thùng rác","restore-trash":"Khôi phục từ thùng rác"};
    title = labels[action] + ` ${files.length} bộ đề`;
  } else if (["deck-title","deck-rename"].includes(action)) {
    const file = requireFile(form.file);
    const files = await bankFiles(github,version.tree);
    const item = files.find(entry => entry.path === file);
    if (!item || !sha.test(item.sha)) throw new AdminError(404,"Không tìm thấy bộ đề.");
    const record = settings.decks[file] || {hidden:false};
    if (action === "deck-title") {
      const label = typeof form.title === "string" ? form.title.trim().normalize("NFC") : "";
      if ([...label].length > 160 || /[\p{Cc}\p{Cf}]/u.test(label)) {
        throw new AdminError(422,"Tên hiển thị không hợp lệ hoặc vượt 160 ký tự.");
      }
      if (label) record.title = label;
      else delete record.title;
      settings.decks[file] = record;
      title = "Sửa tên hiển thị " + file;
    } else {
      const name = requireFile(form.name);
      if (!/^[a-z0-9][a-z0-9-]{0,63}\.json$/.test(name)) {
        throw new AdminError(422,"Tên mới chỉ dùng chữ thường không dấu, số, dấu gạch ngang và đuôi .json.");
      }
      const aliases = settings.aliases || (settings.aliases = {});
      if (files.some(entry => entry.path === name) || Object.hasOwn(aliases,name) || Object.hasOwn(settings.decks,name)) {
        throw new AdminError(409,"Tên file đã được sử dụng. Hãy chọn tên khác.");
      }
      for (const old of Object.keys(aliases)) if (aliases[old] === file) aliases[old] = name;
      aliases[file] = name;
      settings.decks[name] = record;
      delete settings.decks[file];
      paths.push({path:"quiz-bank/" + file,mode:item.mode,type:"blob",sha:null},
        {path:"quiz-bank/" + name,mode:item.mode,type:"blob",sha:item.sha});
      title = "Đổi tên file " + file + " → " + name;
    }
  } else if (["assign","hide","restore"].includes(action)) {
    const file = requireFile(form.file);
    if (!(await bankFiles(github,version.tree)).some(item => item.path === file)) throw new AdminError(404,"Không tìm thấy bộ đề.");
    const current = settings.decks[file];
    if (current?.deleted) throw new AdminError(409,"Bộ đề đang nằm trong thùng rác.");
    const published = current && Object.hasOwn(current,"subject") ? current :
      (await publishedQuizzes(env))?.find(item => item.file === file);
    const subject = settings.subjects.some(item => item.id === published?.subject) ? published.subject :
      published?.subject === null ? null : undefined;
    assign(settings,file,action === "assign" ? selectSubject(settings,form) : subject,
      action === "assign" ? current?.hidden === true : action === "hide");
    title = {assign:"Phân môn",hide:"Ẩn bộ đề",restore:"Khôi phục bộ đề"}[action] + " " + file;
  } else if (action === "subject-add") {
    selectSubject(settings,{newSubject:textTitle(form.title)});
    title = "Thêm môn học";
  } else if (["subject-rename","subject-delete","subject-move","subject-hide","subject-show"].includes(action)) {
    const i = settings.subjects.findIndex(item => item.id === form.subject);
    if (i === -1) throw new AdminError(422,"Môn học không tồn tại.");
    if (action === "subject-rename") {
      const title = textTitle(form.title);
      if (settings.subjects.some((item,index) => index !== i && item.title.toLowerCase() === title.toLowerCase())) {
        throw new AdminError(422,"Đã có môn học mang tên này.");
      }
      settings.subjects[i].title = title;
    }
    if (action === "subject-hide") {
      const published = await publishedQuizzes(env);
      for (const item of published || []) {
        if (item.subject !== form.subject || typeof item.file !== "string" || !QUIZ_FILE.test(item.file) || item.file === "catalog.json") continue;
        const record = settings.decks[item.file] || {hidden:false};
        if (!Object.hasOwn(record,"subject")) settings.decks[item.file] = {...record,subject:form.subject};
      }
      settings.subjects[i].hidden = true;
    }
    if (action === "subject-show") delete settings.subjects[i].hidden;
    if (action === "subject-delete") {
      settings.subjects.splice(i,1);
      for (const [file,record] of Object.entries(settings.decks)) {
        if (record.subject === form.subject) record.subject = null;
      }
    }
    if (action === "subject-move") {
      if (form.direction !== -1 && form.direction !== 1) throw new AdminError(422,"Thứ tự môn không hợp lệ.");
      const other = i + form.direction;
      if (other >= 0 && other < settings.subjects.length) {
        [settings.subjects[i],settings.subjects[other]] = [settings.subjects[other],settings.subjects[i]];
      }
    }
    title = action === "subject-hide" ? "Ẩn môn " + settings.subjects[i].title :
      action === "subject-show" ? "Hiện môn " + settings.subjects[i].title : "Cập nhật danh mục môn học";
  } else {
    throw new AdminError(422,"Thao tác quản trị không hợp lệ.");
  }

  const next = settingsText(settings);
  if (next !== original) paths.push(baseEntry(settingsPath,next));
  if (!paths.length) throw new AdminError(422,"Không có thay đổi để tạo PR.");
  const commit = await commitTree(github,version.tree,paths,[version.main],title + ` (${user.login})`);
  const autoPublish = user.role === "admin";
  const branch = (autoPublish ? "quiz-admin-auto/" : "quiz-admin/") + crypto.randomUUID();
  await github("/git/refs","POST",{ref:"refs/heads/" + branch,sha:commit});
  try {
    const pull = await github("/pulls","POST",{title,head:branch,base:"main",body:`Thay đổi do ${user.login} đề xuất từ trang quản trị kho đề.`});
    return {...prResult(env.GITHUB_REPOSITORY,pull.number),autoPublish};
  } catch (error) {
    if (error instanceof GitHubError && [400,401,403,404,422].includes(error.status)) {
      await github("/git/refs/heads/" + branch,"DELETE").catch(() => {});
    }
    throw error;
  }
}

export async function handleAdmin(request, env, limitedJson) {
  const url = new URL(request.url);
  const path = url.pathname;
  try {
    if (request.method === "GET" && assets.has(path) && env.ADMIN_ASSETS && (!env.ADMIN_ORIGIN || url.origin === env.ADMIN_ORIGIN)) {
      const asset = await env.ADMIN_ASSETS.fetch(new URL(assets.get(path),url));
      const headers = adminHeaders();
      const contentType = asset.headers.get("Content-Type");
      if (contentType) headers.set("Content-Type",contentType);
      return new Response(asset.body,{status:asset.status,headers});
    }
    if (!configured(env) || url.origin !== env.ADMIN_ORIGIN) throw new AdminError(503,"Trang quản trị chưa được cấu hình.");
    const github = gitHubClient(env.GITHUB_REPOSITORY,env.GITHUB_TOKEN);
    if (request.method === "GET" && path === "/admin/login") return await beginLogin(request,env);
    if (request.method === "GET" && path === "/admin/callback") return await finishLogin(request,env,github);
    if (!path.startsWith("/admin/api/")) throw new AdminError(404,"Không tìm thấy trang quản trị.");
    if (!["GET","POST"].includes(request.method)) throw new AdminError(405,"Phương thức không được hỗ trợ.");
    if (request.method === "POST" && request.headers.get("Origin") !== env.ADMIN_ORIGIN) {
      throw new AdminError(403,"Yêu cầu không đến từ trang quản trị.");
    }
    if (request.method === "POST" && path === "/admin/api/logout") return endSession(adminHeaders());
    const user = await requireSession(request,env,github);
    if (request.method === "GET" && path === "/admin/api/session") return json(200,{login:user.login,role:user.role});
    if (request.method === "GET" && path === "/admin/api/library") {
      const {main,tree,settings} = await mainVersion(github);
      const [files,publicItems] = await Promise.all([bankFiles(github,tree),publishedQuizzes(env)]);
      const published = new Map((publicItems || []).map(item => [item.file,item]));
      const hiddenSubjects = new Set(settings.subjects.filter(subject => subject.hidden).map(subject => subject.id));
      const aliases = settings.aliases || {};
      return json(200,{base:main,subjects:settings.subjects,aliases,decks:files.map(item => {
        const record = settings.decks[item.path] || {};
        const market = published.get(item.path);
        const subject = Object.hasOwn(record,"subject") ? record.subject : market?.subject ?? null;
        return {
          file:item.path,title:record.title || market?.title || item.path,displayTitle:record.title || "",
          size:item.size,count:market?.count ?? null,credit:market?.credit || "",
          subject,subjectHidden:hiddenSubjects.has(subject),deleted:record.deleted === true,hidden:record.hidden === true
        };
      })});
    }
    if (request.method === "GET" && path === "/admin/api/deck-preview") {
      return json(200,await quizPreview(github,requireFile(url.searchParams.get("file"))));
    }
    if (request.method === "GET" && path === "/admin/api/pending") return json(200,await pending(github,env.GITHUB_REPOSITORY,url));
    if (request.method === "GET" && path === "/admin/api/activity") return json(200,await activity(github,env,url));
    const change = /^\/admin\/api\/changes\/([1-9][0-9]{0,11})$/.exec(path);
    if (request.method === "GET" && change) {
      const pull = await github(`/pulls/${change[1]}`);
      if (!sameRepository(pull,env.GITHUB_REPOSITORY) || !adminBranch.test(pull.head.ref)) {
        throw new AdminError(404,"Không tìm thấy thay đổi quản trị.");
      }
      return json(200,{status:pull.merged === true ? "merged" : pull.state});
    }
    if (request.method === "GET" && path === "/admin/api/reports") return json(200,await openReports(env));
    if (request.method === "POST" && ["/admin/api/propose","/admin/api/report-close","/admin/api/upload"].includes(path)) {
      if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("Content-Type") || "")) {
        throw new AdminError(415,"Cần Content-Type application/json.");
      }
      const form = await limitedJson(request,path === "/admin/api/upload" ? MAX_REQUEST_BYTES : 16_384);
      if (!form || typeof form !== "object" || Array.isArray(form)) throw new AdminError(422,"Dữ liệu quản trị không hợp lệ.");
      if (path === "/admin/api/report-close") {
        if (!(await closeReport(env,form.id,user.login))) throw new AdminError(404,"Yêu cầu đã được xử lý hoặc không tồn tại.");
        return new Response(null,{status:204,headers:adminHeaders()});
      }
      if (path === "/admin/api/propose" && form.action === "upload") throw new AdminError(422,"Đường tải đề không hợp lệ.");
      if (path === "/admin/api/upload") form.action = "upload";
      if (user.role === "staff" && !["hide","restore","bulk-hide"].includes(form.action)) {
        throw new AdminError(403,"Thao tác này cần quyền quản trị.");
      }
      return json(201,await propose(github,env,form,user));
    }
    throw new AdminError(404,"Không tìm thấy thao tác quản trị.");
  } catch (error) {
    if (error instanceof AdminError || !(error instanceof GitHubError) && [400,413].includes(error.status)) {
      return json(error.status,{message:error.message});
    }
    if (error instanceof GitHubError && [409,422].includes(error.status)) {
      return json(409,{message:"GitHub chưa nhận thay đổi. Hãy tải lại và kiểm tra trạng thái PR."});
    }
    console.error("Quiz admin failed",error.name,error.status || "");
    return json(502,{message:"Chưa kết nối được với GitHub. Vui lòng thử lại."});
  }
}
