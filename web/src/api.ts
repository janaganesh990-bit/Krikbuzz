export class ApiError extends Error {
  constructor(public status: number, message: string) {super(message); this.name='ApiError'}
}
export async function api<T>(path: string, token?: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch(path, {
    method: body !== undefined ? 'POST' : 'GET',
    headers: {'Accept':'application/json', ...(body !== undefined ? {'Content-Type':'application/json'} : {}), ...(token ? {'Authorization': 'Bearer ' + token} : {})},
    ...(body !== undefined ? {body: JSON.stringify(body)} : {}), signal
  });
  const data = await res.json().catch(() => null);
  if (res.ok && (data === null || typeof data !== 'object')) {
    throw new ApiError(502, 'The API returned an invalid response. Check that the backend is running.');
  }
  if (!res.ok) throw new ApiError(res.status, typeof data?.error === 'string' ? data.error : typeof data?.message === 'string' ? data.message : 'Request failed (' + res.status + ')');
  return data as T;
}
export function humanError(error: unknown) {
  if(error instanceof ApiError) {
    if(error.status===401) return 'Please sign in again.';
    if(error.status===429) return 'Too many requests. Please wait a moment before trying again.';
    if(error.status===422) return error.message || 'This message did not pass moderation.';
    if(error.status===503) return 'The service is temporarily unavailable. Try again shortly.';
  }
  return error instanceof Error ? error.message : 'Something went wrong. Please try again.';
}
