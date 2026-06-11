// Geometry.Keystone from the Mac editor, in decoded linear ProPhoto coordinates.
// Undo the centred camera rotation and fill the largest inscribed output frame.
namespace keystone {
struct Point { double x, y, z; };

void sample(const FloatImage& image, double x, double y, float* out) {
    const double fx = std::clamp(x - 0.5, 0.0, double(image.width - 1)), fy = std::clamp(y - 0.5, 0.0, double(image.height - 1));
    const uint32_t x0 = uint32_t(fx), y0 = uint32_t(fy);
    const uint32_t x1 = std::min(x0 + 1, image.width - 1), y1 = std::min(y0 + 1, image.height - 1);
    for (int c = 0; c < 3; ++c) {
        auto value = [&](uint32_t ix, uint32_t iy) { return image.rgb[(size_t(iy) * image.width + ix) * 3 + c]; };
        const double top = std::lerp(value(x0, y0), value(x1, y0), fx - x0);
        const double bottom = std::lerp(value(x0, y1), value(x1, y1), fx - x0);
        out[c] = float(std::lerp(top, bottom, fy - y0));
    }
}

void correct(FloatImage& image, double vertical, double horizontal) {
    if (vertical == 0 && horizontal == 0) return;
    const double w = image.width, h = image.height, cx = w * 0.5, cy = h * 0.5;
    const double f = std::max(w, h);
    const double radians = std::acos(-1.0) / 180.0;
    const double sa = std::sin(vertical * radians), ca = std::cos(vertical * radians);
    const double sb = std::sin(horizontal * radians), cb = std::cos(horizontal * radians);
    const double centre_x = sb / (ca * cb), centre_y = -sa / ca;
    auto source = [&](double x, double y, double fill) -> Point {
        const double u = (x - cx) * fill / f + centre_x;
        const double v = (y - cy) * fill / f + centre_y;
        const double ry = ca * v + sa;
        const double rz = ca - sa * v;
        const double z = sb * u + cb * rz;
        return {cx + f * (cb * u - sb * rz) / z, cy + f * ry / z, z};
    };
    auto inside = [&](double scale) {
        for (double x : {0.0, w}) for (double y : {0.0, h}) {
            const Point p = source(x, y, scale);
            if (p.z < 1e-9 || p.x < -1e-6 || p.x > w + 1e-6 || p.y < -1e-6 || p.y > h + 1e-6) return false;
        }
        return true;
    };
    double fill = 1.0;
    if (!inside(fill)) {
        double lo = 0, hi = 1;
        for (int i = 0; i < 48; ++i) {
            const double mid = (lo + hi) * 0.5;
            if (inside(mid)) lo = mid; else hi = mid;
        }
        fill = std::max(lo, 0.001);
    }
    std::vector<float> out(image.rgb.size());
    for (uint32_t y = 0; y < image.height; ++y) for (uint32_t x = 0; x < image.width; ++x) {
        const Point p = source(x + 0.5, y + 0.5, fill);
        sample(image, p.x, p.y, out.data() + (size_t(y) * image.width + x) * 3);
    }
    image.rgb.swap(out);
}
} // namespace keystone

// FrameEdit.filmEdge.framing, in the coordinates of the whole oriented source.
FloatImage gate_geometry(const FloatImage& source, const Json& geometry) {
    auto num = [](const Json& object, const char* name, double fallback, double low, double high) {
        const double v = object.at(name).as_double(fallback);
        if (!std::isfinite(v) || v < low || v > high) throw HostError{"bad_request", std::string("Invalid gate geometry: ") + name};
        return v;
    };
    const Json& crop = geometry.at("crop");
    const double ox = num(crop, "x", 0, 0, 1), oy = num(crop, "y", 0, 0, 1);
    const double cw = num(crop, "width", 1, .00001, 1) * source.width;
    const double ch = num(crop, "height", 1, .00001, 1) * source.height;
    const double cx = ox * source.width + cw / 2, cy = oy * source.height + ch / 2;
    const int turns = int(num(geometry, "quarterTurns", 0, 0, 3));
    const double angle = num(geometry, "angle", 0, -45, 45) * std::acos(-1.) / 180.;
    const double cs = std::cos(angle), sn = std::sin(angle);
    const bool flip_x = geometry.at("flipH").as_bool(false), flip_y = geometry.at("flipV").as_bool(false);
    FloatImage out;
    out.width = std::max(1u, uint32_t(std::lround(turns % 2 ? ch : cw)));
    out.height = std::max(1u, uint32_t(std::lround(turns % 2 ? cw : ch)));
    out.rgb.resize(size_t(out.width) * out.height * 3);
    for (uint32_t y = 0; y < out.height; ++y) for (uint32_t x = 0; x < out.width; ++x) {
        double u = (x + .5) / out.width - .5, v = (y + .5) / out.height - .5;
        if (flip_x) u = -u;
        if (flip_y) v = -v;
        if (turns % 2) { std::swap(u, v); v = -v; }
        if (turns >= 2) { u = -u; v = -v; }
        keystone::sample(source, cx + u * cw * cs - v * ch * sn, cy + u * cw * sn + v * ch * cs,
                         out.rgb.data() + (size_t(y) * out.width + x) * 3);
    }
    return out;
}

// FilmFraming.resolved replaces the crop, retaining the photograph's straighten, turns and flips.
Json resolved_gate(const FloatImage& source, double ratio, const Json& kept, const Json& photo) {
    const double w = source.width, h = source.height;
    const int turns = int(photo.at("quarterTurns").as_double(0)) % 4;
    const double aspect = turns % 2 ? 1. / ratio : ratio;
    double cw = std::min(w, h * aspect), ch = cw / aspect;
    double cx = .5 * w, cy = .5 * h;
    const Json& crop = kept.at("crop");
    const double kw = crop.at("width").as_double(0) * w, kh = crop.at("height").as_double(0) * h;
    if (kw > 0 && kh > 0 && std::abs(kw / kh / aspect - 1) < .01) {
        cx = crop.at("x").as_double(0) * w + kw / 2;
        cy = crop.at("y").as_double(0) * h + kh / 2;
        cw = kw; ch = kh;
        if (kept.at("angle").as_double(0) != photo.at("angle").as_double(0)) {
            const Json& intended = kept.at("intendedSize");
            if (intended.is_object()) {
                cw = intended.at("width").as_double(kw/w)*w;
                ch = intended.at("height").as_double(kh/h)*h;
            }
        }
    }
    const double a = photo.at("angle").as_double(0) * std::acos(-1.) / 180.;
    const double co = std::abs(std::cos(a)), si = std::abs(std::sin(a));
    const double scale = std::min({1., 2 * std::min(cx,w-cx) / (cw*co+ch*si),
                                   2 * std::min(cy,h-cy) / (cw*si+ch*co)});
    cw *= scale; ch *= scale;
    Json rect = Json::object();
    rect.set("x",number(std::clamp((cx-cw/2)/w, 0.,1.)));
    rect.set("y",number(std::clamp((cy-ch/2)/h, 0.,1.)));
    rect.set("width",number(cw/w)); rect.set("height",number(ch/h));
    Json out = photo.is_object() ? photo : Json::object();
    out.set("crop",std::move(rect));
    return out;
}

// Turn a tightly indexed raster clockwise. The engine derives the first 90°
// from the gate shape; its host carries the remaining turn around development.
namespace film_direction {
template<class T>
void turn(const T* pixels, uint32_t w, uint32_t h, size_t stride, size_t channels, int quarter_turns, std::vector<T>& out) {
    const uint32_t out_w = quarter_turns % 2 ? h : w;
    out.resize(size_t(w)*h*channels);
    for (uint32_t y=0; y<h; ++y) for (uint32_t x=0; x<w; ++x) {
        uint32_t xx=x, yy=y;
        if (quarter_turns==1) { xx=h-1-y; yy=x; }
        if (quarter_turns==2) { xx=w-1-x; yy=h-1-y; }
        if (quarter_turns==3) { xx=y; yy=w-1-x; }
        std::copy_n(pixels+(size_t(y)*stride+x)*channels,channels,out.data()+(size_t(yy)*out_w+xx)*channels);
    }
}

void source(FloatImage& frame, int turns) {
    if (!turns) return;
    std::vector<float> pixels;
    turn(frame.rgb.data(),frame.width,frame.height,frame.width,3,4-turns,pixels);
    frame.rgb.swap(pixels);
    if (turns%2) std::swap(frame.width,frame.height);
}

spk_result canvas(const spk_result& input, int turns, std::vector<uint16_t>& storage) {
    auto out=input;
    if (!turns) return out;
    turn(input.rgba16,input.width,input.height,input.row_stride_px ? input.row_stride_px : input.width,4,turns,storage);
    if (turns%2) std::swap(out.width,out.height);
    out.rgba16=storage.data();
    out.row_stride_px=out.width;
    return out;
}
}
