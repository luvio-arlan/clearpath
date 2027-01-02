// Only the two scrolling series live here. The WebView owns focus, inspection,
// the accessible slider, scale changes and the fallback for interrupted samples.
#import <AppKit/AppKit.h>
#import <QuartzCore/QuartzCore.h>
#import <objc/runtime.h>

static char sequenceKey, plotKey;

static void slide(CALayer *layer, NSString *property, double start, double end, double seconds) {
    [layer setValue:@(end) forKeyPath:property];
    if (start == end) {
        [layer removeAnimationForKey:property];
        return;
    }
    CABasicAnimation *animation = [CABasicAnimation animationWithKeyPath:property];
    animation.fromValue = @(start);
    animation.toValue = @(end);
    animation.duration = seconds;
    animation.timingFunction = [CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionLinear];
    [layer addAnimation:animation forKey:property];
}

@interface CPTrafficLine : NSObject
@property(nonatomic, strong) CAShapeLayer *stroke;
@property(nonatomic, strong) CAGradientLayer *fill;
@property(nonatomic, strong) CAShapeLayer *area;
@property(nonatomic, strong) CALayer *dot;
@property(nonatomic, strong) CALayer *halo;
@end

@implementation CPTrafficLine
- (instancetype)initWithContent:(CALayer *)content overlay:(CALayer *)overlay down:(BOOL)down {
    if ((self = [super init])) {
        _stroke = [CAShapeLayer layer];
        _stroke.fillColor = nil;
        _stroke.lineCap = kCALineCapRound;
        _stroke.lineJoin = kCALineJoinRound;
        _stroke.lineWidth = down ? 1.6 : 1.3;
        _stroke.opacity = down ? 1 : 0.9;
        _area = [CAShapeLayer layer];
        _fill = [CAGradientLayer layer];
        _fill.mask = _area;
        [content addSublayer:_fill];
        [content addSublayer:_stroke];
        _dot = [CALayer layer];
        CGFloat radius = down ? 2.6 : 2.2;
        _dot.bounds = CGRectMake(0, 0, radius * 2, radius * 2);
        _dot.cornerRadius = radius;
        if (down) {
            _halo = [CALayer layer];
            _halo.frame = CGRectMake(radius - 5.5, radius - 5.5, 11, 11);
            _halo.cornerRadius = 5.5;
            _halo.opacity = 0.18;
            [_dot addSublayer:_halo];
        }
        [overlay addSublayer:_dot];
    }
    return self;
}

- (void)update:(NSDictionary *)line bounds:(CGRect)bounds mid:(CGFloat)mid scale:(CGFloat)scale
          head:(CGFloat)head advance:(CGFloat)advance seconds:(double)seconds {
    NSUInteger color = [line[@"color"] unsignedIntegerValue];
    NSColor *ink = [NSColor colorWithSRGBRed:((color >> 16) & 255) / 255.0
                                     green:((color >> 8) & 255) / 255.0
                                      blue:(color & 255) / 255.0 alpha:1];
    _stroke.strokeColor = _dot.backgroundColor = _halo.backgroundColor = ink.CGColor;
    _stroke.contentsScale = _area.contentsScale = scale;
    _stroke.frame = _fill.frame = _area.frame = bounds;
    CGFloat h = CGRectGetHeight(bounds);
    _fill.startPoint = CGPointMake(0, (_halo ? 4 : mid) / h);
    _fill.endPoint = CGPointMake(0, (_halo ? mid : h - 4) / h);
    _fill.colors = @[(id)[ink colorWithAlphaComponent:_halo ? 0.28 : 0.02].CGColor,
                     (id)[ink colorWithAlphaComponent:_halo ? 0.02 : 0.24].CGColor];

    // Every run begins with x,y, followed by zero or more cubic segments.
    CGMutablePathRef stroke = CGPathCreateMutable(), area = CGPathCreateMutable();
    for (NSArray<NSNumber *> *run in line[@"runs"]) {
        CGFloat first = run[0].doubleValue;
        CGPathMoveToPoint(stroke, NULL, first, run[1].doubleValue);
        if (run.count == 2) {
            CGPathAddLineToPoint(stroke, NULL, first + 0.01, run[1].doubleValue);
            continue;
        }
        CGPathMoveToPoint(area, NULL, first, run[1].doubleValue);
        for (NSUInteger i = 2; i < run.count; i += 6) {
            CGFloat x1 = run[i].doubleValue, y1 = run[i+1].doubleValue;
            CGFloat x2 = run[i+2].doubleValue, y2 = run[i+3].doubleValue;
            CGFloat x = run[i+4].doubleValue, y = run[i+5].doubleValue;
            CGPathAddCurveToPoint(stroke, NULL, x1, y1, x2, y2, x, y);
            CGPathAddCurveToPoint(area, NULL, x1, y1, x2, y2, x, y);
        }
        CGPathAddLineToPoint(area, NULL, run[run.count-2].doubleValue, mid);
        CGPathAddLineToPoint(area, NULL, first, mid);
        CGPathCloseSubpath(area);
    }
    _stroke.path = stroke;
    _area.path = area;
    CGPathRelease(stroke);
    CGPathRelease(area);

    NSArray *keys = line[@"keys"];
    NSMutableArray *values = [NSMutableArray array], *times = [NSMutableArray array];
    NSMutableArray *curves = [NSMutableArray array];
    for (NSArray<NSNumber *> *key in keys) {
        [values addObject:key[1]];
        [times addObject:key[0]];
        if (values.count < keys.count) {
            [curves addObject:[CAMediaTimingFunction functionWithControlPoints:1.f/3 :key[2].floatValue :2.f/3 :key[3].floatValue]];
        }
    }
    _dot.position = CGPointMake(head + advance, [values.lastObject doubleValue]);
    slide(_dot, @"position.x", head, head + advance, seconds);
    CAKeyframeAnimation *movement = [CAKeyframeAnimation animationWithKeyPath:@"position.y"];
    movement.duration = seconds;
    movement.values = values;
    movement.keyTimes = times;
    movement.timingFunctions = curves;
    [_dot addAnimation:movement forKey:@"height"];
}
@end

@interface CPTrafficPlot : NSView
@property(nonatomic, strong) CALayer *clip;
@property(nonatomic, strong) CALayer *content;
@property(nonatomic, strong) NSArray<CPTrafficLine *> *lines;
@end

@implementation CPTrafficPlot
- (BOOL)isFlipped { return YES; }
- (NSView *)hitTest:(NSPoint)point { return nil; }
- (BOOL)isAccessibilityElement { return NO; }

- (instancetype)initWithFrame:(NSRect)rect {
    if ((self = [super initWithFrame:rect])) {
        self.wantsLayer = YES;
        _clip = [CALayer layer];
        _clip.anchorPoint = CGPointZero;
        _clip.position = CGPointMake(2, 0);
        _clip.masksToBounds = YES;
        [self.layer addSublayer:_clip];
        _content = [CALayer layer];
        _content.anchorPoint = CGPointZero;
        [_clip addSublayer:_content];
        _lines = @[[[CPTrafficLine alloc] initWithContent:_content overlay:self.layer down:YES],
                   [[CPTrafficLine alloc] initWithContent:_content overlay:self.layer down:NO]];
    }
    return self;
}

- (void)paint:(NSDictionary *)sample {
    CGFloat head = [sample[@"head"] doubleValue], advance = [sample[@"advance"] doubleValue];
    CGFloat shift = [sample[@"shift"] doubleValue], scroll = [sample[@"scroll"] doubleValue];
    CGFloat width = NSWidth(self.bounds), height = NSHeight(self.bounds);
    double seconds = [sample[@"duration"] doubleValue] / 1000.;
    _clip.bounds = CGRectMake(0, 0, head + advance, height);
    slide(_clip, @"bounds.size.width", head, head + advance, seconds);
    _content.bounds = CGRectMake(0, 0, ceil(width * 1.4), height);
    slide(_content, @"position.x", shift, shift - scroll, seconds);
    for (NSUInteger i = 0; i < _lines.count; ++i) {
        [_lines[i] update:sample[@"lines"][i] bounds:_content.bounds mid:[sample[@"mid"] doubleValue]
                     scale:self.window.backingScaleFactor head:head+2 advance:advance seconds:seconds];
    }
}
@end

// Revision belongs to the WKWebView, so late messages cannot resurrect an old
// plot or silence a fresh one when the main window is reopened.
bool cp_traffic_update(void *ptr, uint64_t sequence, const uint8_t *bytes, size_t length) {
    NSView *view = (__bridge NSView *)ptr;
    if (![NSThread isMainThread] || !view) return false;
    NSNumber *previous = objc_getAssociatedObject(view, &sequenceKey);
    if (previous && sequence <= previous.unsignedLongLongValue) return false;
    objc_setAssociatedObject(view, &sequenceKey, @(sequence), OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    CPTrafficPlot *plot = objc_getAssociatedObject(view, &plotKey);
    NSDictionary *sample = nil;
    if (length) {
        NSData *data = [NSData dataWithBytesNoCopy:(void *)bytes length:length freeWhenDone:NO];
        sample = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
    }
    NSArray<NSNumber *> *viewport = sample[@"viewport"];
    NSSize size = view.bounds.size;
    if (!sample || !view.window || fabs(size.width - viewport[0].doubleValue) > 1 ||
        fabs(size.height - viewport[1].doubleValue) > 1 || view.inLiveResize) {
        [plot removeFromSuperview];
        objc_setAssociatedObject(view, &plotKey, nil, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
        return length == 0;
    }
    NSArray<NSNumber *> *rect = sample[@"bounds"];
    CGFloat y = rect[1].doubleValue, h = rect[3].doubleValue;
    NSRect frame = NSMakeRect(rect[0].doubleValue, view.isFlipped ? y : size.height - y - h, rect[2].doubleValue, h);
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    if (!plot) {
        plot = [[CPTrafficPlot alloc] initWithFrame:frame];
        [view addSubview:plot positioned:NSWindowAbove relativeTo:nil];
        objc_setAssociatedObject(view, &plotKey, plot, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    }
    plot.frame = frame;
    [plot paint:sample];
    [CATransaction commit];
    return true;
}
