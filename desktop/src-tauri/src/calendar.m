#import <EventKit/EventKit.h>
#import <Foundation/Foundation.h>

static NSString *status(void) {
    switch ([EKEventStore authorizationStatusForEntityType:EKEntityTypeEvent]) {
        case EKAuthorizationStatusFullAccess: return @"ready";
        case EKAuthorizationStatusNotDetermined: return @"prompt";
        case EKAuthorizationStatusWriteOnly: return @"writeOnly";
        default: return @"denied";
    }
}

static NSDictionary *readCalendar(NSDictionary *query) {
    NSString *access = status();
    BOOL prompt = [query[@"requestAccess"] isEqual:@YES] &&
        ([access isEqual:@"prompt"] || [access isEqual:@"writeOnly"]);
    if (!prompt && ![access isEqual:@"ready"]) return @{@"status":access};
    EKEventStore *store = [[EKEventStore alloc] init];
    if (prompt) {
        dispatch_semaphore_t finished = dispatch_semaphore_create(0);
        [store requestFullAccessToEventsWithCompletion:^(__unused BOOL granted, __unused NSError *error) {
            dispatch_semaphore_signal(finished);
        }];
        dispatch_semaphore_wait(finished, dispatch_time(DISPATCH_TIME_NOW, 60 * NSEC_PER_SEC));
        access = status();
        if (![access isEqual:@"ready"]) return @{@"status":access};
    }
    NSMutableArray *calendars = [NSMutableArray array];
    NSMutableArray *events = [NSMutableArray array];
    NSMutableArray *selected = [NSMutableArray array];
    for (EKCalendar *calendar in [store calendarsForEntityType:EKEntityTypeEvent]) {
        NSString *identifier = calendar.calendarIdentifier;
        if (!identifier) continue;
        [calendars addObject:@{@"id":identifier, @"label":calendar.title ?: @"Calendar",
            @"account":calendar.source.sourceIdentifier ?: @"local", @"source":calendar.source.title ?: @"On My Mac"}];
        if ([query[@"ids"] containsObject:identifier]) [selected addObject:calendar];
    }
    BOOL partial = NO;
    // EventKit interprets a nil or empty calendar filter as every calendar.
    if (selected.count) {
        NSDate *from = [NSDate dateWithTimeIntervalSince1970:[query[@"from"] doubleValue] / 1000];
        NSDate *to = [NSDate dateWithTimeIntervalSince1970:[query[@"to"] doubleValue] / 1000];
        if ([to timeIntervalSinceDate:from] <= 0 || [to timeIntervalSinceDate:from] > 45 * 86400) return nil;
        NSPredicate *range = [store predicateForEventsWithStartDate:from endDate:to calendars:selected];
        NSDateFormatter *day = [[NSDateFormatter alloc] init];
        day.locale = [NSLocale localeWithLocaleIdentifier:@"en_US_POSIX"];
        day.timeZone = NSTimeZone.localTimeZone;
        day.dateFormat = @"yyyy-MM-dd";
        NSISO8601DateFormatter *iso = [[NSISO8601DateFormatter alloc] init];
        for (EKEvent *event in [store eventsMatchingPredicate:range]) {
            if (event.status == EKEventStatusCanceled || !event.startDate || !event.endDate || !event.calendar.calendarIdentifier) continue;
            if (events.count >= 5000) { partial = YES; break; }
            [events addObject:@{
                @"calendarId": event.calendar.calendarIdentifier,
                @"id": event.eventIdentifier ?: event.calendarItemIdentifier ?: @"",
                @"title": event.title ?: @"Busy", @"location":event.location ?: @"",
                @"allDay":@(event.allDay),
                @"start": event.allDay ? [day stringFromDate:event.startDate] : [iso stringFromDate:event.startDate],
                @"end": event.allDay ? [day stringFromDate:event.endDate] : [iso stringFromDate:event.endDate]
            }];
        }
    }
    return @{@"status":access, @"calendars":calendars, @"events":events, @"partial":@(partial)};
}

char *ac_read_calendar(const char *input) {
    @autoreleasepool {
        @try {
            NSData *data = [NSData dataWithBytes:input length:strlen(input)];
            NSDictionary *query = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
            if (![query isKindOfClass:NSDictionary.class] || ![query[@"ids"] isKindOfClass:NSArray.class]) return NULL;
            NSDictionary *result = readCalendar(query);
            if (!result) return NULL;
            NSData *json = [NSJSONSerialization dataWithJSONObject:result options:0 error:nil];
            if (!json) return NULL;
            return strndup(json.bytes, json.length);
        } @catch (NSException *exception) {
            return NULL;
        }
    }
}

void ac_free_calendar(char *result) { free(result); }
