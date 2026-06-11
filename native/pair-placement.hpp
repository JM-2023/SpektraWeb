// The half-frame compositor in HalfFramePair.swift and PiecePlacer.swift.
// Coordinates are top-left, in pixels after the source's clockwise turn.
namespace pair_layout {
PairPlacement read(const Json& value) {
    PairPlacement p;
    if (value.is_null()) return p;
    if (!value.is_object()) throw HostError{"bad_request", "a frame placement must be an object"};
    auto number = [&](const char* name, double fallback) {
        if (!value.has(name)) return fallback;
        const Json& v = value.at(name);
        if (!v.is_number() || !std::isfinite(v.as_double()))
            throw HostError{"bad_request", std::string("invalid frame placement ") + name};
        return v.as_double();
    };
    p.scale = std::clamp(number("scale", 1), 1., 4.);
    p.x = std::clamp(number("x", 0), -1., 1.);
    p.y = std::clamp(number("y", 0), -1., 1.);
    const double turns = number("quarter_turns", 0);
    if (std::trunc(turns) != turns) throw HostError{"bad_request", "quarter_turns must be an integer"};
    p.flipped = value.at("flipped").as_bool(false);
    p.hidden = value.at("hidden").as_bool(false);
    p.turns = (int(std::fmod(turns, 4.)) + 4) % 4;
    return p;
}

struct Window { double x, y, width, height; };
Window window(const FloatImage& source, const PairPlacement& p, bool vertical, double zoom, double gate_aspect = 0) {
    const double width = p.turns % 2 ? source.height : source.width;
    const double height = p.turns % 2 ? source.width : source.height;
    const double aspect = gate_aspect > 0 ? gate_aspect : vertical ? 24. / 18. : 18. / 24.;
    const double w = std::min(width, height * aspect) / zoom;
    const double h = std::min(height, width / aspect) / zoom;
    return {(width - w) * (1 + p.x) * .5, (height - h) * (1 + p.y) * .5, w, h};
}

FloatImage place(const FloatImage& source, const PairPlacement& p, bool vertical, uint32_t w, uint32_t h, double aspect = 0) {
    const Window rect = window(source, p, vertical, p.scale, aspect);
    FloatImage out;
    out.width = w;
    out.height = h;
    out.rgb.resize(size_t(w) * h * 3);
    // Fuse the exact quarter turn, the fractional source rectangle and the
    // resize in one sampling pass. Clamp to the original edge before sampling.
    for (uint32_t y = 0; y < h; ++y) {
        const double v = rect.y + (y + .5) * rect.height / h;
        for (uint32_t x = 0; x < w; ++x) {
            // PiecePlacer mirrors the entire turned photograph before cutting
            // the window. A non-centred crop then samples the opposite side.
            const double input = rect.x + (x + .5) * rect.width / w;
            const double u = p.flipped ? (p.turns % 2 ? source.height : source.width) - input : input;
            double sx = u, sy = v;
            switch (p.turns) {
            case 1: sx = v; sy = source.height - u; break;
            case 2: sx = source.width - u; sy = source.height - v; break;
            case 3: sx = source.width - v; sy = u; break;
            }
            keystone::sample(source, sx, sy, out.rgb.data() + (size_t(y) * w + x) * 3);
        }
    }
    return out;
}

// The Mac meters the placed picture at at most 1024 pixels on its long side.
double exposure(const FloatImage& placed, const std::string& method, double ev) {
    const uint32_t edge = std::max(placed.width, placed.height);
    if (method.empty() || edge <= 1024) return hole_gain(placed, method, ev);
    FloatImage meter;
    const double ratio = 1024. / edge;
    meter.width = std::max(1u, uint32_t(std::lround(placed.width * ratio)));
    meter.height = std::max(1u, uint32_t(std::lround(placed.height * ratio)));
    resize_area(placed.rgb.data(), placed.width, placed.height, 3, meter.width, meter.height, meter.rgb);
    return hole_gain(meter, method, ev);
}

// PieceAsk.longEdge asks for just enough original pixels to fill this exposure's
// visible window. A zoomed hole requires a larger source than its unzoomed mate.
void size_for_hole(FloatImage& source, const PairPlacement& placement, bool vertical,
                   uint32_t width, uint32_t height, double aspect) {
    const auto shown = window(source, placement, vertical, placement.scale, aspect);
    const double k = std::max(width / std::max(1., shown.width), height / std::max(1., shown.height));
    const double original = std::max(source.width, source.height);
    const double edge = std::max(16., std::ceil(original * k));
    scale_export_input(source, std::min(1., edge / original));
}

// Placement changes the visible pixels, but not the initial meter reading.
// Both types of composition apply per-picture and overall trims on top of it.
float picture_gain(const FloatImage& placed, const std::string& method, double ev,
                   std::optional<double> reading, Json& report, const char* key) {
    if (!method.empty()) {
        if (!reading) reading = std::log2(exposure(placed, method, 0));
        report.set(key, number(*reading));
        ev += *reading;
    }
    return float(std::exp2(ev));
}

FloatImage double_exposure(FloatImage first, FloatImage second, const HostDecode& options, Json& report) {
    // DoubleExposure.frameSize: the bottom picture supplies the aspect. At fit,
    // neither turned exposure can be enlarged, regardless of the chosen zoom.
    const double shape = double(first.width) / first.height;
    auto fit = [shape](const FloatImage& photo, const PairPlacement& placement) {
        double w = photo.width, h = photo.height;
        if (placement.turns % 2) std::swap(w, h);
        if (w / h > shape) w = h * shape;
        else h = w / shape;
        return Window{0, 0, w, h};
    };
    const auto bottom = fit(first, options.first_placement);
    const auto top = fit(second, options.second_placement);
    const auto& common = top.width < bottom.width ? top : bottom;
    uint32_t w = std::max(1u, uint32_t(common.width));
    uint32_t h = std::max(1u, uint32_t(common.height));
    if (options.export_long_edge && options.export_long_edge < std::max(w, h)) {
        const double scale = double(options.export_long_edge) / std::max(w, h);
        w = std::max(1l, std::lround(w * scale));
        h = std::max(1l, std::lround(h * scale));
    }
    // DoubleDevelop.pieceFrame lays both pictures directly into the gate.
    // A later central crop would give the wrong windows for offsets or zoom.
    if (options.gate_ratio > 0) {
        if (w / options.gate_ratio > h) w = std::max(1l, std::lround(h * options.gate_ratio));
        else h = std::max(1l, std::lround(w / options.gate_ratio));
        if (std::abs(double(w) - h) <= 1) w = h = std::min(w, h);
    }
    const double aspect = double(w) / h;
    auto layer = [&](FloatImage source, const PairPlacement& p, const std::string& method, double ev,
                     std::optional<double> reading, const char* key) {
        size_for_hole(source, p, false, w, h, aspect);
        auto placed = place(source, p, false, w, h, aspect);
        const float weight = picture_gain(placed, method, ev, reading, report, key);
        for (float& pixel : placed.rgb) pixel *= weight;
        return placed;
    };
    if (options.first_placement.hidden && options.second_placement.hidden)
        throw HostError{"bad_request", "At least one exposure is required"};
    // An eye preview keeps the combined frame but only meters and adds the selected exposure.
    if (options.first_placement.hidden)
        return layer(std::move(second), options.second_placement, options.second_meter, options.second_ev,
                     options.second_reading, "second_reading_ev");
    auto a = layer(std::move(first), options.first_placement, options.first_meter, options.first_ev,
                   options.first_reading, "first_reading_ev");
    if (options.second_placement.hidden) return a;
    auto b = layer(std::move(second), options.second_placement, options.second_meter, options.second_ev,
                   options.second_reading, "second_reading_ev");
    for (size_t i = 0; i < a.rgb.size(); ++i) a.rgb[i] += b.rgb[i];
    return a;
}

FloatImage piece(FloatImage first, FloatImage second, const HostDecode& options, Json& report, double export_scale) {
    const bool vertical = options.pair_turned;
    const Window a = window(first, options.first_placement, vertical, 1);
    const Window b = window(second, options.second_placement, vertical, 1);
    const uint32_t longest = std::max({first.width, first.height, second.width, second.height});
    // Compute the hole at fit, independent of zoom or spacing. No whole piece
    // grows longer than its longest source at the camera's 1 mm advance.
    const double fit = vertical ? std::min(a.width, b.width) : std::min(a.height, b.height);
    const uint32_t across = std::max(8u, uint32_t(std::floor(std::min(fit, longest * 24. / 37.) * export_scale)));
    const uint32_t along = std::max(6u, uint32_t(std::lround(across * 18. / 24.)));
    const uint32_t advance = uint32_t(std::lround(along * (18 + options.spacing_mm) / 18));
    const uint32_t w = vertical ? across : along, h = vertical ? along : across;
    FloatImage out;
    out.width = vertical ? across : along + advance;
    out.height = vertical ? along + advance : across;
    out.rgb.assign(size_t(out.width) * out.height * 3, 0.f);

    auto lay = [&](FloatImage source, const PairPlacement& placement, bool last, const std::string& metering, double ev,
                   std::optional<double> reading, const char* report_key) {
        if (export_scale < 1) size_for_hole(source, placement, vertical, w, h, 0);
        auto placed = place(source, placement, vertical, w, h);
        source = {};
        const float gain = picture_gain(placed, metering, ev, reading, report, report_key);
        const uint32_t x0 = last && !vertical ? advance : 0, y0 = last && vertical ? advance : 0;
        for (uint32_t y = 0; y < h; ++y) {
            float* to = out.rgb.data() + (size_t(y + y0) * out.width + x0) * 3;
            const float* from = placed.rgb.data() + size_t(y) * w * 3;
            for (size_t k = 0; k < size_t(w) * 3; ++k) to[k] = from[k] * gain;
        }
    };
    lay(std::move(first), options.first_placement, options.pair_swap, options.first_meter, options.first_ev,
        options.first_reading, "first_reading_ev");
    lay(std::move(second), options.second_placement, !options.pair_swap, options.second_meter, options.second_ev,
        options.second_reading, "second_reading_ev");
    return out;
}
}  // namespace pair_layout
