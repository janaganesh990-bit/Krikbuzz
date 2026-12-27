export type AuthMode = 'login'|'signup';
export type AppRoute = {view:'landing'}|{view:'match';matchId:string}|{view:'auth';mode:AuthMode;matchId:string;from:'landing'|'match'};
export const DEFAULT_MATCH='demo';

export function parseRoute(pathname:string,search:string):AppRoute {
  const p=new URLSearchParams(search);
  const path=pathname.replace(/\/$/,'');
  const view=p.get('view');
  const matchId=p.get('match')?.trim()||DEFAULT_MATCH;
  if(view==='auth'||path==='/login'||path==='/signin'||path==='/signup') {
    return {view:'auth',mode:p.get('mode')==='signup'||path==='/signup'?'signup':'login',matchId,from:p.get('from')==='match'?'match':'landing'};
  }
  if(view==='match'||path==='/match'||path==='/matches'||p.has('match'))return {view:'match',matchId};
  return {view:'landing'};
}

export function routeHref(route:AppRoute):string {
  if(route.view==='landing')return '/';
  const p=new URLSearchParams({view:route.view,match:route.matchId});
  if(route.view==='auth'){p.set('mode',route.mode);p.set('from',route.from);}
  return '/?'+p.toString();
}
