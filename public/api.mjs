// HTTP calls. A failure is an ApiError with the contract's error code, or 'network'.

export class ApiError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

async function call(path, { method = 'GET', body, signal } = {}) {
  let status = 0;
  let data = null;
  try {
    const response = await fetch(`/api/${path}`, {
      method,
      signal,
      headers: body ? { 'content-type': 'application/json' } : {},
      body: body && JSON.stringify(body),
    });
    status = response.status;
    if (status !== 204) data = await response.json();
  } catch (error) {
    signal?.throwIfAborted();
    // A server error may come without a JSON body; its status still counts.
    if (status < 400) throw new ApiError(0, 'network');
  }
  signal?.throwIfAborted();
  if (status >= 400) throw new ApiError(status, data?.error?.code ?? 'internal');
  return data;
}

const repoPath = (id, rest) => `repos/${encodeURIComponent(id)}/${rest}`;

export const api = {
  login: (password) => call('login', { method: 'POST', body: { password } }),
  repos: (signal) => call('repos', { signal }),
  extensions: () => call('extensions'),
  versions: (id, signal) => call(repoPath(id, 'versions'), { signal }),
  refresh: (id) => call(repoPath(id, 'refresh'), { method: 'POST' }),
  files: (id, sha, signal) => call(repoPath(id, `files/${sha}`), { signal }),
  history: (id, signal) => call(repoPath(id, 'history'), { signal }),
  sizes: (id, signal) => call(repoPath(id, 'sizes'), { signal }),
  compare: (id, from, to, signal) => call(repoPath(id, `compare/${from}/${to}`), { signal }),
};
