import {describe,expect,it} from 'vitest';
import {parseRoute,routeHref,type AppRoute} from './appRoute';

describe('landing and match navigation',()=>{
  it('starts at home and accepts direct match links',()=>{
    expect(parseRoute('/','')).toEqual({view:'landing'});
    expect(parseRoute('/match','')).toEqual({view:'match',matchId:'demo'});
    expect(parseRoute('/matches/','?match=campus')).toEqual({view:'match',matchId:'campus'});
    expect(parseRoute('/','?view=match&match=series%2Fgame+1')).toEqual({view:'match',matchId:'series/game 1'});
  });
  it('keeps the match and return destination in login and signup links',()=>{
    expect(parseRoute('/signup','')).toEqual({view:'auth',mode:'signup',matchId:'demo',from:'landing'});
    expect(parseRoute('/signin','?match=campus&from=match')).toEqual({view:'auth',mode:'login',matchId:'campus',from:'match'});
    expect(parseRoute('/','?view=auth&mode=unexpected&from=unknown&match=')).toEqual({view:'auth',mode:'login',matchId:'demo',from:'landing'});
  });
  it('round trips routes for refresh and browser history',()=>{
    const routes:AppRoute[]=[{view:'landing'},{view:'match',matchId:'college & test'},{view:'auth',mode:'signup',matchId:'campus',from:'match'},{view:'auth',mode:'login',matchId:'demo',from:'landing'}];
    for(const route of routes){
      const url=new URL(routeHref(route),'https://krikbuzz.example');
      expect(parseRoute(url.pathname,url.search)).toEqual(route);
    }
  });
});
