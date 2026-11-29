#import <AppKit/AppKit.h>

// A single utterance per process keeps cancellation and late callbacks isolated.
@interface Speaker : NSObject <NSSpeechSynthesizerDelegate>
@end
@implementation Speaker
- (void)speechSynthesizer:(NSSpeechSynthesizer *)sender willSpeakWord:(NSRange)range ofString:(NSString *)text {
    printf("%lu\n", (unsigned long)range.location);
    fflush(stdout);
}
- (void)speechSynthesizer:(NSSpeechSynthesizer *)sender didFinishSpeaking:(BOOL)finished {
    exit(finished ? 0 : 1);
}
@end

int main(void) {
    @autoreleasepool {
        NSString *path = [@"~/.config/codex-voice/config.json" stringByExpandingTildeInPath];
        NSData *data = [NSData dataWithContentsOfFile:path];
        id settings = data ? [NSJSONSerialization JSONObjectWithData:data options:0 error:nil] : nil;
        NSString *voice = [settings isKindOfClass:NSDictionary.class] ? settings[@"speech_voice"] : nil;
        NSSpeechSynthesizer *synth = [NSSpeechSynthesizer new];
        if ([voice isKindOfClass:NSString.class] && voice.length && ![synth setVoice:voice]) return 1;
        char *line = NULL;
        size_t size = 0;
        ssize_t count = getline(&line, &size, stdin);
        if (count <= 0) return 1;
        NSDictionary *request = [NSJSONSerialization JSONObjectWithData:[NSData dataWithBytes:line length:count] options:0 error:nil];
        free(line);
        Speaker *delegate = [Speaker new];
        synth.delegate = delegate;
        synth.rate *= [request[@"rate"] floatValue];
        synth.volume = [request[@"volume"] floatValue];
        if (![synth startSpeakingString:request[@"text"]]) return 1;
        dispatch_source_t input = dispatch_source_create(DISPATCH_SOURCE_TYPE_READ, STDIN_FILENO, 0, dispatch_get_main_queue());
        dispatch_source_set_event_handler(input, ^{
            char commands[32];
            ssize_t n = read(STDIN_FILENO, commands, sizeof commands);
            if (n <= 0) exit(0);
            for (ssize_t i = 0; i < n; ++i) {
                if (commands[i] == 'p') [synth pauseSpeakingAtBoundary:NSSpeechImmediateBoundary];
                if (commands[i] == 'r') [synth continueSpeaking];
            }
        });
        dispatch_resume(input);
        [[NSRunLoop currentRunLoop] run];
    }
    return 0;
}
