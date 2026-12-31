export class GitHubError extends Error {
  constructor(status, method) {
    super("GitHub API " + method + " returned " + status);
    this.status = status;
  }
}

export function validRepository(repository) {
  return typeof repository === "string" && /^[a-z0-9_.-]+\/[a-z0-9_.-]+$/i.test(repository) &&
    !repository.split("/").some(part => part === "." || part === "..");
}

export function gitHubClient(repository, token) {
  const endpoint = "https://api.github.com" + (repository ? "/repos/" + repository : "");
  return async function github(path, method = "GET", body) {
    const headers = {
      Accept: "application/vnd.github+json",
      Authorization: "Bearer " + token,
      "User-Agent": "tn-quiz-submission",
      "X-GitHub-Api-Version": "2022-11-28"
    };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const response = await fetch(endpoint + path, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "manual", signal: AbortSignal.timeout(body === undefined ? 12_000 : 60_000)
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new GitHubError(response.status, method);
    }
    return response.status === 204 ? null : response.json();
  };
}
