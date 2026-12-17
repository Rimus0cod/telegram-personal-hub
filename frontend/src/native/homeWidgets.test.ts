import {describe,it,expect} from 'vitest';
import {activeWidget,foodWidget,localDay,scheduleWidget} from './homeWidgets';
import type {SessionDetail,SessionSummary} from '../workout/types';
import type {NextScheduledWorkout} from '../workout/schedule-utils';

describe('home screen snapshots',()=>{
  const profile={id:2,calorie_target:2050,protein_target:130,carbs_target:240,fat_target:65};
  it('does not expose a food diary or confuse missing grams with known zero',()=>{
    expect(foodWidget([{calories:2150,protein:null,fat:0,carbs:61.8},
      {calories:25,protein:11.5,fat:0,carbs:0}],profile)).toEqual({
      calories:2175,goal:2050,protein:{goal:130,value:12,partial:true},
      fat:{goal:65,value:0,partial:false},carbs:{goal:240,value:62,partial:false},
    });
  });
  it('keeps a real empty day at zero',()=>{
    expect(foodWidget([],profile).calories).toBe(0);
  });
  it('uses local drafts and respects the current exercise',()=>{
    const session={name:'A',exercises:[
      {id:1,exercise_name:'A',sort_order:0,sets:[{completed:true}]},
      {id:2,exercise_name:'B',sort_order:1,sets:[{completed:false}]},
    ]} as SessionDetail;
    expect(activeWidget(session)).toEqual({state:'active',title:'B',total:2,done:1});
    expect(activeWidget(session,1).title).toBe('A');
  });
  it('switches from summary to plan at local midnight',()=>{
    const when=new Date(2026,5,2,23,59);
    const previous={status:'completed',finished_at:when.toISOString(),duration_seconds:3600,
      completed_sets:14,actual_volume:3125,unknown_actual_sets:1,name:'A'} as SessionSummary;
    const next={isToday:true,entry:{title:'B'},week:{week_number:2}} as NextScheduledWorkout;
    expect(scheduleWidget(localDay(when),previous,next)).toMatchObject({state:'done',minutes:60,volume:3125,partial:true});
    expect(scheduleWidget('2026-06-03',previous,next)).toMatchObject({state:'plan',title:'B'});
    expect(scheduleWidget('2026-06-03',undefined,{...next,isToday:false}).state).toBe('rest');
    expect(scheduleWidget('2026-06-03',undefined,null).state).toBe('free');
  });
});
