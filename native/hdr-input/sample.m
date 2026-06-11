// Reproduce the Mac FrameDecoder colour transform without compression losses.
#import <CoreGraphics/CoreGraphics.h>
#import <CoreImage/CoreImage.h>
#import <Foundation/Foundation.h>
#import <Metal/Metal.h>

static CGColorSpaceRef linearProPhoto(void) {
    const CGFloat white[] = {.9642, 1, .8249};
    const CGFloat black[] = {0, 0, 0};
    const CGFloat gamma[] = {1, 1, 1};
    const CGFloat matrix[] = {.7976749, .2880402, 0, .1351917, .7118741, 0,
                              .0313534, .0000857, .8252100};
    return CGColorSpaceCreateCalibratedRGB(white, black, gamma, matrix);
}

static NSData *encodedCube(int side) {
    NSMutableData *encoded = [NSMutableData dataWithLength:(size_t)side * side * side * 8];
    uint16_t *pixels = (uint16_t *)encoded.mutableBytes;
    for (int blue = 0; blue < side; ++blue) {
        for (int green = 0; green < side; ++green) {
            for (int red = 0; red < side; ++red) {
                size_t at = 4 * (red + side * (green + side * blue));
                pixels[at] = lround(65535. * red / (side - 1));
                pixels[at + 1] = lround(65535. * green / (side - 1));
                pixels[at + 2] = lround(65535. * blue / (side - 1));
                pixels[at + 3] = 65535;
            }
        }
    }
    return encoded;
}

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc != 3) return 1;
        const int side = atoi(argv[1]);
        if (side < 2 || side > 100) return 1;
        id<MTLDevice> device = MTLCreateSystemDefaultDevice();
        if (!device) return 2;

        CGColorSpaceRef target = linearProPhoto();
        CGColorSpaceRef working = CGColorSpaceCreateWithName(kCGColorSpaceExtendedLinearSRGB);
        CIContext *context = [CIContext contextWithMTLDevice:device options:@{
            kCIContextWorkingColorSpace: (__bridge id)working,
            kCIContextWorkingFormat: @(kCIFormatRGBAh),
            kCIContextCacheIntermediates: @NO,
            kCIContextHighQualityDownsample: @YES
        }];
        CGColorSpaceRelease(working);
        NSData *encoded = encodedCube(side);
        NSMutableData *samples = [NSMutableData dataWithLength:(size_t)side * side * side * 4 * sizeof(float)];
        const CFStringRef names[] = {
            kCGColorSpaceITUR_709_PQ, kCGColorSpaceITUR_709_HLG,
            kCGColorSpaceITUR_2100_PQ, kCGColorSpaceITUR_2100_HLG,
            kCGColorSpaceDisplayP3_PQ, kCGColorSpaceDisplayP3_HLG
        };
        const int primaries[] = {1, 1, 9, 9, 12, 12};
        NSString *directory = [NSString stringWithUTF8String:argv[2]];
        for (int i = 0; i < 6; ++i) {
            CGColorSpaceRef source = CGColorSpaceCreateWithName(names[i]);
            CIImage *cube = [CIImage imageWithBitmapData:encoded bytesPerRow:side * 8
                                                    size:CGSizeMake(side, side * side)
                                                  format:kCIFormatRGBA16 colorSpace:source];
            [context render:cube toBitmap:samples.mutableBytes rowBytes:side * 16
                     bounds:cube.extent format:kCIFormatRGBAf colorSpace:target];
            CGColorSpaceRelease(source);
            NSString *name = [NSString stringWithFormat:@"table-%d-%d-%d.linear",
                                side, primaries[i], i % 2 ? 18 : 16];
            if (![samples writeToFile:[directory stringByAppendingPathComponent:name] atomically:YES])
                return 3;
        }
        CGColorSpaceRelease(target);
    }
    return 0;
}
