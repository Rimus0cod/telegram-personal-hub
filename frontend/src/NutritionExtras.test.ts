import {describe,it,expect} from 'vitest';
import {mealFood,weekSummary} from './NutritionExtras';
import {scaleFoodNutrition} from './nutrition-serving';

describe('food diary',()=>{
  const entry={day:'2026-12-01',calories:235,protein:null,carbs:21.1,fat:0};
  it('keeps original nutrients and unknown macros when a portion is reused',()=>{
    const food=mealFood({...entry,id:42,name:'Lunch',serving_grams:273});
    expect(scaleFoodNutrition(food,273)).toEqual({calories:235,protein:null,carbs:21.1,fat:0});
  });
  it('averages logged days only, including a recorded zero',()=>{
    const totals=weekSummary([entry,entry,{...entry,day:'2026-12-02',calories:0,protein:20}]);
    expect(totals.days).toBe(2);
    expect(totals.calories.value).toBe(235);
    expect(totals.protein).toEqual({value:10,partial:true});
    expect(totals.fat).toEqual({value:0,partial:false});
    expect(weekSummary([]).calories.value).toBe(0);
  });
});
