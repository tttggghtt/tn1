export const QUIZ_FILE = /^[a-z0-9][a-z0-9_-]{0,63}\.json$/;

export async function publishedQuizzes(env) {
  if (!env.PUBLIC_SITE_URL) return null;
  try {
    const site = new URL(env.PUBLIC_SITE_URL);
    if (site.protocol !== "https:" || !site.pathname.endsWith("/")) return null;
    const response = await fetch(new URL("quiz-bank/catalog.json",site),{redirect:"manual",signal:AbortSignal.timeout(5000)});
    if (!response.ok) return null;
    const {quizzes} = await response.json();
    return Array.isArray(quizzes) ? quizzes : null;
  } catch {
    return null;
  }
}

export async function createReport(env, form) {
  if (!env.QUIZ_REPORTS || !env.PUBLIC_SITE_URL) return {status:503,data:{message:"Chức năng yêu cầu gỡ chưa được bật."}};
  const file = form?.file;
  const reason = typeof form?.reason === "string" ? form.reason.trim() : "";
  if (typeof file !== "string" || file === "catalog.json" || !QUIZ_FILE.test(file) || !reason || reason.length > 800) {
    return {status:422,data:{message:"Chọn đúng bộ đề và nhập lý do tối đa 800 ký tự."}};
  }
  const quizzes = await publishedQuizzes(env);
  if (!quizzes) return {status:503,data:{message:"Chưa kiểm tra được kho đề. Hãy thử lại sau."}};
  const quiz = quizzes.find(item => item.file === file);
  if (!quiz) return {status:404,data:{message:"Bộ đề không còn trong kho công khai."}};
  const id = crypto.randomUUID();
  await env.QUIZ_REPORTS.prepare("INSERT INTO quiz_reports (id, file, reason, created_at) VALUES (?, ?, ?, ?)")
    .bind(id,file,reason,Date.now()).run();
  return {status:201,data:{ok:true}};
}

export async function openReports(env, limit = 50) {
  if (!env.QUIZ_REPORTS) return {enabled:false,reports:[],more:false};
  const {results} = await env.QUIZ_REPORTS.prepare(
    "SELECT id, file, reason, created_at FROM quiz_reports WHERE closed_at IS NULL ORDER BY created_at DESC, id DESC LIMIT ?"
  ).bind(limit + 1).all();
  return {enabled:true,reports:results.slice(0,limit),more:results.length > limit};
}

export async function closedReports(env) {
  if (!env.QUIZ_REPORTS) return [];
  const {results} = await env.QUIZ_REPORTS.prepare(
    "SELECT file, closed_at, closed_by FROM quiz_reports WHERE closed_at IS NOT NULL ORDER BY closed_at DESC, id DESC LIMIT 50"
  ).all();
  return results;
}

export async function closeReport(env, id, login) {
  if (!env.QUIZ_REPORTS || typeof id !== "string" || !/^[0-9a-f-]{36}$/.test(id)) return false;
  const result = await env.QUIZ_REPORTS.prepare("UPDATE quiz_reports SET closed_at = ?, closed_by = ? WHERE id = ? AND closed_at IS NULL")
    .bind(Date.now(),login,id).run();
  return result.meta.changes === 1;
}
