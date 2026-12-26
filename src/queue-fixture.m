// Offline Objective-C tests. No real AX access, UI input, or Music launch.
#import <Cocoa/Cocoa.h>
#import <ApplicationServices/ApplicationServices.h>
#include <assert.h>

static int actions,cancels,attempts,reads,expiredCalls;
static id exposed,focused,app,ready;
static AXError itemStatus,buttonStatus;
static BOOL stall;
static int slowReads,scrolls;
static BOOL laidOut,takesFocus;
static int keys;
static id floating,scrolled;
static AXError limitAX(AXUIElementRef e,float seconds){
 assert(seconds>0&&seconds<=0.401);
 ready=(__bridge id)e;
 return kAXErrorSuccess;
}
static id verify(AXUIElementRef e){
 assert(ready==(__bridge id)e);
 id object=ready; ready=nil; return object;
}
static AXError attribute(AXUIElementRef e,CFStringRef name,CFTypeRef *out){
 id object=verify(e);
 reads++;
 if(stall)return kAXErrorCannotComplete;
 NSString *key=(__bridge NSString*)name;
 if(actions&&slowReads>0&&[key isEqual:@"AXChildren"]&&[object[@"AXRole"] isEqual:@"AXButton"]){
   slowReads--;return kAXErrorCannotComplete;
 }
 id value=object[key];
 if(object==app&&[key isEqual:@"AXFocusedUIElement"])value=focused;
 if(!value)return kAXErrorAttributeUnsupported;
 *out=CFBridgingRetain(value);
 return kAXErrorSuccess;
}
static AXError act(AXUIElementRef e,CFStringRef cmd){
 id object=verify(e);
 if(CFEqual(cmd,kAXCancelAction)){cancels++;return kAXErrorSuccess;}
 actions++;
 if([object[@"AXRole"] isEqual:@"AXMenuItem"]){attempts++;return itemStatus;}
 if(exposed)object[@"AXChildren"]=@[exposed];
 if(object[@"focusAfterPress"])focused=object[@"focusAfterPress"];
 if(object[@"floatAfterPress"])floating=object[@"floatAfterPress"];
 return buttonStatus;
}
static AXError listActions(AXUIElementRef e,CFArrayRef *out){
 verify(e);
 *out=(__bridge_retained CFArrayRef)@[@"AXRemove"];
 return kAXErrorSuccess;
}
static AXError setValue(AXUIElementRef e,CFStringRef name,CFTypeRef value){
 id object=verify(e);
 if(CFEqual(name,CFSTR("AXScrollToVisible"))){scrolls++;if(laidOut)[object[@"button"] setObject:object[@"visible"] forKey:@"AXFrame"];}
 else if(CFEqual(name,kAXSelectedRowsAttribute))[object setObject:(__bridge id)value forKey:@"AXSelectedRows"];
 else if(CFEqual(name,kAXFocusedAttribute)){if(takesFocus)focused=object;}
 else scrolled=(__bridge id)value;
 return kAXErrorSuccess;
}
static AXError owner(AXUIElementRef e,pid_t *pid){*pid=42;return kAXErrorSuccess;}
static CFArrayRef windows(CGWindowListOption option,CGWindowID relative){
 NSDictionary *box=CFBridgingRelease(CGRectCreateDictionaryRepresentation(CGRectMake(10,10,100,100)));
 return CFBridgingRetain(floating?@[@{(id)kCGWindowOwnerPID:@42,(id)kCGWindowLayer:@101,(id)kCGWindowBounds:box}]:@[]);
}
static AXError hitTest(AXUIElementRef e,float x,float y,AXUIElementRef *out){
 verify(e);assert(x==60&&y>10&&y<110);
 if(!floating)return kAXErrorNoValue;
 *out=(__bridge_retained AXUIElementRef)floating;return kAXErrorSuccess;
}
static void post(pid_t pid,CGEventRef e){
 assert(CGEventGetIntegerValueField(e,kCGKeyboardEventKeycode)==36&&!CGEventGetFlags(e));keys++;
}
#define QUEUE_FIXTURE 1
#define CGEventPostToPid post
#define AXUIElementSetAttributeValue setValue
#define AXUIElementGetPid owner
#define CGWindowListCopyWindowInfo windows
#define AXUIElementCopyElementAtPosition hitTest
#define AXUIElementSetMessagingTimeout limitAX
#define AXUIElementCopyAttributeValue attribute
#define AXUIElementPerformAction act
#define AXUIElementCopyActionNames listActions
#define usleep(t) (stopAt-=(t)/1000000.0)
#include "queue.m"
static NSDictionary *row(NSString *key){
 return @{@"AXChildren":@[@{@"AXChildren":@[@{@"AXValue":@"Song"},@{@"AXValue":@"By"},@{@"AXIdentifier":key}]}]};
}
static NSMutableDictionary *button(void){
 return [@{@"AXRole":@"AXButton",@"AXIdentifier":@"upNextButton",@"AXEnabled":@YES} mutableCopy];
}
static NSDictionary *menu(NSArray *titles){
 NSMutableArray *entries=[NSMutableArray array];
 for(NSString *title in titles)[entries addObject:@{@"AXRole":@"AXMenuItem",@"AXTitle":title,@"AXEnabled":@YES}];
 return @{@"AXRole":@"AXMenu",@"AXChildren":entries};
}
static id box(CGFloat y,CGFloat height){
 CGRect r=CGRectMake(0,y,100,height);
 return CFBridgingRelease(AXValueCreate(kAXValueCGRectType,&r));
}
// One queue row at y 500 below a 100 point tall view, moving to y 40 on scroll.
static NSDictionary *hiddenRow(NSMutableDictionary *btn){
 btn[@"AXIdentifier"]=@"actionButton";btn[@"AXFrame"]=box(900,30);
 NSDictionary *cell=@{@"AXChildren":@[@{@"AXValue":@"Song"},@{@"AXValue":@"By"},btn],@"button":btn,@"visible":box(45,30)};
 return @{@"AXChildren":@[cell],@"AXFrame":box(40,48)};
}
static void resetFixture(void){
 scrolls=keys=0;laidOut=takesFocus=YES;floating=scrolled=nil;
 actions=cancels=attempts=reads=slowReads=0;
 stall=NO;buttonStatus=itemStatus=kAXErrorSuccess;exposed=focused=nil;
 stopAt=uptime()+4;
 app=@{@"AXRole":@"AXApplication"};
}
int main(void){
 @autoreleasepool{
   resetFixture();
   NSMutableDictionary *btn=button();
   app=@{@"AXWindows":@[btn]};
   NSDictionary *open=@{@"op":@"open"};
   assert([readApp(app,open)[@"error"] isEqual:@"manualOpen"]);
   btn[@"AXValue"]=@0;
   assert([readApp(app,open)[@"error"] isEqual:@"manualOpen"]);
   btn[@"AXRole"]=@"AXCheckBox";
   btn[@"AXEnabled"]=@NO;
   assert([readApp(app,open)[@"error"] isEqual:@"manualOpen"]);
   btn[@"AXEnabled"]=@YES;
   btn[@"AXValue"]=@1;
   assert([readApp(app,open)[@"error"] isEqual:@"manualOpen"]);
   btn[@"AXValue"]=@0;
   assert([readApp(app,@{@"op":@"read"})[@"error"] isEqual:@"hidden"]);
   assert(actions==0);
   assert([readApp(app,open)[@"error"] isEqual:@"manualOpen"]);
   assert(actions==1);
   NSDictionary *table=@{@"AXRole":@"AXTable",@"AXRows":@[]};
   NSDictionary *panel=@{@"AXRole":@"AXGroup",@"AXIdentifier":@"headerContainer",@"AXChildren":@[table]};
   app=@{@"AXWindows":@[btn,panel]};
   assert([readApp(app,open)[@"items"] count]==0&&actions==1);
   NSArray *movedHead=@[row(@"action"),row(@"actionButton"),row(@"actionButton")];
   assert(isQueueHead(movedHead,1));
   assert(!isQueueHead(movedHead,2));
   assert(!isHeader(@[@{@"AXValue":@"partial"}]));
   assert(isHeader((@[@{},@{@"AXIdentifier":@"action"}])));
   assert(!item((@[@{},@{@"AXIdentifier":@"actionButton"}]),1));
   NSDictionary *req=@{@"op":@"dedupe",@"index":@1,@"head":@0,@"title":@"Song",@"by":@"By"};
   NSArray *invalid=@[row(@"action"),row(@"actionButton")];
   assert([change(app,nil,invalid,req)[@"error"] isEqual:@"changed"]&&actions==1);
   resetFixture();
   exposed=menu(@[@"Play Next",@"插播"]);
   itemStatus=kAXErrorCannotComplete;
   assert([insertNext(app,button())[@"error"] isEqual:@"unconfirmed"]);
   assert(attempts==1&&cancels==1);
   resetFixture();
   exposed=menu(@[@"其它"]);
   assert([insertNext(app,button())[@"error"] isEqual:@"unavailableAction"]);
   assert(!attempts&&cancels==1);
   resetFixture();
   btn=button();
   btn[@"focusAfterPress"]=menu(@[@"从队列中移除",@"插播"]);
   assert([insertNext(app,btn)[@"error"] isEqual:@"menuTimeout"]);
   assert(!attempts&&cancels==1);
   resetFixture();
   exposed=menu(@[@"插播"]);slowReads=16;
   assert([insertNext(app,button())[@"ok"] boolValue]);
   assert(!slowReads&&actions==2&&attempts==1&&!cancels);
   resetFixture();
   btn=button();btn[@"focusAfterPress"]=menu(@[@"从队列中移除",@"插播"]);
   slowReads=1000;stopAt=uptime()+0.2;
   assert([insertNext(app,btn)[@"error"] isEqual:@"menuTimeout"]);
   assert(actions==1&&slowReads>0);
   assert(!attempts&&cancels==1);
   resetFixture();
   focused=menu(@[@"Remove from Queue"]);
   assert([insertNext(app,button())[@"error"] isEqual:@"menu"]);
   assert(!actions&&!cancels);
   resetFixture();
   buttonStatus=kAXErrorCannotComplete;
   exposed=menu(@[@"插播"]);
   assert([insertNext(app,button())[@"ok"] boolValue]);
   assert(attempts==1&&!cancels);
   // A row outside the visible list is laid out before its button is pressed.
   NSDictionary *top=@{@"op":@"top",@"index":@0,@"title":@"Song",@"by":@"By"};
   NSDictionary *list=@{@"AXParent":@{@"AXFrame":box(0,100),@"AXVerticalScrollBar":@{@"AXValue":@0.5}}};
   resetFixture();
   exposed=menu(@[@"插播"]);
   assert([change(app,list,@[hiddenRow(button())],top)[@"ok"] boolValue]);
   assert(scrolls==1&&actions==2&&attempts==1&&!cancels&&!scrolled);
   // Never press a button that did not come into view.
   resetFixture();
   laidOut=NO;exposed=menu(@[@"插播"]);
   assert([change(app,list,@[hiddenRow(button())],top)[@"error"] isEqual:@"offscreen"]);
   assert(scrolls==1&&!actions);
   resetFixture();
   scrollBack(@{@"AXValue":@0.7},@0.5);
   assert([scrolled isEqual:@0.5]);
   // Direct play sends one Return, only to the focused table with this row alone.
   NSMutableDictionary *(^queueTable)(void)=^{return [@{@"AXRole":@"AXTable"} mutableCopy];};
   NSDictionary *direct=@{@"op":@"jump",@"index":@0,@"title":@"Song",@"by":@"By"};
   resetFixture();
   assert([change(app,queueTable(),@[row(@"actionButton")],direct)[@"ok"] boolValue]);
   assert(keys==2&&!actions&&!scrolls);
   resetFixture();
   takesFocus=NO;focused=menu(@[@"dialog"]);
   assert([change(app,queueTable(),@[row(@"actionButton")],direct)[@"error"] isEqual:@"unfocused"]);
   assert(!keys&&!actions);
   resetFixture();
   assert([change(app,queueTable(),@[row(@"actionButton")],@{@"op":@"jump",@"index":@0,@"title":@"Other",@"by":@"By"})[@"error"] isEqual:@"changed"]);
   assert(!keys&&!focused);
   // A menu reachable only on screen is closed, and never selected from.
   resetFixture();
   btn=button();
   btn[@"floatAfterPress"]=menu(@[@"从队列中移除",@"插播"]);
   assert([insertNext(app,btn)[@"error"] isEqual:@"menuTimeout"]);
   assert(!attempts&&cancels==1);
   resetFixture();
   floating=menu(@[@"从队列中移除"]);
   assert([insertNext(app,button())[@"error"] isEqual:@"menu"]);
   assert(!actions&&!cancels);
   resetFixture();
   assert([boundedRead(@{@"budgetMs":@5},uptime()-1)[@"error"] isEqual:@"timeout"]);
   assert(!actions&&!reads);
   resetFixture();stall=YES;
   BOOL timedOut=NO;
   @try{attr(btn,@"AXRole");}@catch(NSException *e){timedOut=[e.name isEqual:@"MusicAXTimeout"];}
   assert(timedOut&&reads==1&&!actions);
   stopAt=uptime()-1;
   @try{perform(btn,kAXPressAction);}@catch(NSException *e){expiredCalls++;}
   assert(expiredCalls==1&&!actions);
   puts("PASS: native switch, headers, row guards, direct play, menus, single-dispatch, deadlines and stalled AX");
 }
 return 0;
}
