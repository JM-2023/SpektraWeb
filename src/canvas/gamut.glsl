// CAM16-UCS gamut compression from SpektraLab's OutputTransform.swift.
// uProofCmax is the original 64 × 720 engine table for the target gamut.
uniform highp sampler2D uProofCmax;
uniform bool uProofActive;
uniform float uProofK[22], uProofToXYZ[9], uProofFromXYZ[9];
uniform mat3 uProofMatrix;
vec3 compressProof(vec3 rgb) {
    int nh=textureSize(uProofCmax,0).x, nL=textureSize(uProofCmax,0).y;
    float F_L = uProofK[0], N_bb = uProofK[1], N_cb = uProofK[2], n_ = uProofK[3],
                z = uProofK[4], A_w = uProofK[5], c_ = uProofK[6], N_c = uProofK[7];
    float L_grid0 = uProofK[8], L_grid1 = uProofK[9], h_grid0 = uProofK[10], h_step = uProofK[11];
    float threshold = uProofK[12], limit = uProofK[13], power_ = uProofK[14];
    float D0 = uProofK[19], D1 = uProofK[20], D2 = uProofK[21];
    float e_c = pow(1.64 - pow(0.29, n_), 0.73);
    float inv_FL4 = pow(F_L, 0.25);

    float r = rgb.x, g = rgb.y, b_ = rgb.z;
    float X = uProofToXYZ[0] * r + uProofToXYZ[1] * g + uProofToXYZ[2] * b_;
    float Y = uProofToXYZ[3] * r + uProofToXYZ[4] * g + uProofToXYZ[5] * b_;
    float Z = uProofToXYZ[6] * r + uProofToXYZ[7] * g + uProofToXYZ[8] * b_;
    X *= 100.0; Y *= 100.0; Z *= 100.0;

    float R = 0.401288 * X + 0.650173 * Y - 0.051461 * Z;
    float G = -0.250268 * X + 1.204414 * Y + 0.045854 * Z;
    float B = -0.002079 * X + 0.048952 * Y + 0.953127 * Z;

    float Rc = D0 * R, Gc = D1 * G, Bc = D2 * B;
    float sR = Rc >= 0.0 ? 1.0 : -1.0, sG = Gc >= 0.0 ? 1.0 : -1.0, sB = Bc >= 0.0 ? 1.0 : -1.0;
    float fR = pow(F_L * abs(Rc) / 100.0, 0.42);
    float fG = pow(F_L * abs(Gc) / 100.0, 0.42);
    float fB = pow(F_L * abs(Bc) / 100.0, 0.42);
    float Ra = 400.0 * sR * fR / (27.13 + fR) + 0.1;
    float Ga = 400.0 * sG * fG / (27.13 + fG) + 0.1;
    float Ba = 400.0 * sB * fB / (27.13 + fB) + 0.1;

    float a = Ra - 12.0 * Ga / 11.0 + Ba / 11.0;
    float bb = (Ra + Ga - 2.0 * Ba) / 9.0;
    float hrad = atan(bb, a);
    float e_t = 0.25 * (cos(hrad + 2.0) + 3.8);

    float A = (2.0 * Ra + Ga + Ba / 20.0 - 0.305) * N_bb;
    float Aratio = A / A_w;
    float sJ = Aratio >= 0.0 ? 1.0 : -1.0;
    float J = 100.0 * sJ * pow(abs(Aratio), c_ * z);

    float den = Ra + Ga + 21.0 * Ba / 20.0;
    float t = 0.0;
    if (den != 0.0) t = (50000.0 / 13.0 * N_c * N_cb * e_t * sqrt(a * a + bb * bb)) / den;
    float sq = sqrt(abs(J) / 100.0);
    float C = (t > 0.0) ? pow(t, 0.9) * sq * e_c : 0.0;
    float M = C * inv_FL4;

    float Mp = (1.0 / 0.0228) * log(1.0 + 0.0228 * M);
    float Jp = 1.7 * J / (1.0 + 0.007 * J);

    float Lc = min(max(Jp, L_grid0), L_grid1);
    float Li = (Lc - L_grid0) / (L_grid1 - L_grid0) * float(nL-1);
    int l0 = int(floor(Li)); l0 = min(max(l0, 0), nL - 2);
    float lf = Li - float(l0);
    float hi_ = (hrad - h_grid0) / h_step;
    float hfl = floor(hi_);
    int nhi = nh;
    int h0 = (int(hfl) % nhi + nhi) % nhi;     // Python-style modulo
    int h1 = (h0 + 1) % nhi;
    float hf = hi_ - hfl;
    float c00=texelFetch(uProofCmax,ivec2(h0,l0),0).r, c01=texelFetch(uProofCmax,ivec2(h1,l0),0).r;
    float c10=texelFetch(uProofCmax,ivec2(h0,l0+1),0).r, c11=texelFetch(uProofCmax,ivec2(h1,l0+1),0).r;
    float Cmax = (1.0 - lf) * ((1.0 - hf) * c00 + hf * c01) + lf * ((1.0 - hf) * c10 + hf * c11);
    float safe = Cmax > 1e-9 ? Cmax : 1e-9;

    float d = Mp / safe;
    if (d > threshold) {
        float sc = limit - threshold;
        float xk = (d - threshold) / sc;
        float yk = xk / pow(1.0 + pow(xk, power_), 1.0 / power_);
        d = threshold + sc * yk;
    }
    float Mp_new = d * safe;

    float M_new = (exp(Mp_new * 0.0228) - 1.0) / 0.0228;
    float J_new = Jp / (1.7 - 0.007 * Jp);
    float C_new = M_new / inv_FL4;

    float sJ2 = J_new >= 0.0 ? 1.0 : -1.0;
    float A2 = A_w * sJ2 * pow(abs(J_new) / 100.0, 1.0 / (c_ * z));
    float sq2 = sqrt(abs(J_new) / 100.0);
    float t2 = (sq2 > 0.0 && C_new > 0.0) ? pow(C_new / (sq2 * e_c), 1.0 / 0.9) : 0.0;
    float ca = cos(hrad), sa = sin(hrad);
    float p2 = A2 / N_bb + 0.305;
    float p3 = 21.0 / 20.0;
    float a2, b2;
    if (t2 == 0.0) { a2 = 0.0; b2 = 0.0; }
    else {
        float p1 = ((50000.0 / 13.0) * N_c * N_cb * e_t) / t2;
        if (abs(sa) >= abs(ca)) {
            float p4 = p1 / sa;
            b2 = (p2 * (2.0 + p3) * (460.0 / 1403.0)) /
                 (p4 + (2.0 + p3) * (220.0 / 1403.0) * (ca / sa) - (27.0 / 1403.0) + p3 * (6300.0 / 1403.0));
            a2 = b2 * (ca / sa);
        } else {
            float p5 = p1 / ca;
            a2 = (p2 * (2.0 + p3) * (460.0 / 1403.0)) /
                 (p5 + (2.0 + p3) * (220.0 / 1403.0) - ((27.0 / 1403.0) - p3 * (6300.0 / 1403.0)) * (sa / ca));
            b2 = a2 * (sa / ca);
        }
    }
    float Ra2 = (460.0 * p2 + 451.0 * a2 + 288.0 * b2) / 1403.0;
    float Ga2 = (460.0 * p2 - 891.0 * a2 - 261.0 * b2) / 1403.0;
    float Ba2 = (460.0 * p2 - 220.0 * a2 - 6300.0 * b2) / 1403.0;

    float vm, sv, base_;
    vm = Ra2 - 0.1; sv = vm >= 0.0 ? 1.0 : -1.0;
    base_ = (abs(vm) < 400.0) ? (27.13 * abs(vm)) / (400.0 - abs(vm)) : 0.0;
    float Rf = (100.0 / F_L) * sv * pow(base_, 1.0 / 0.42) / D0;
    vm = Ga2 - 0.1; sv = vm >= 0.0 ? 1.0 : -1.0;
    base_ = (abs(vm) < 400.0) ? (27.13 * abs(vm)) / (400.0 - abs(vm)) : 0.0;
    float Gf = (100.0 / F_L) * sv * pow(base_, 1.0 / 0.42) / D1;
    vm = Ba2 - 0.1; sv = vm >= 0.0 ? 1.0 : -1.0;
    base_ = (abs(vm) < 400.0) ? (27.13 * abs(vm)) / (400.0 - abs(vm)) : 0.0;
    float Bf = (100.0 / F_L) * sv * pow(base_, 1.0 / 0.42) / D2;

    float Xn = 1.86206786 * Rf - 1.01125463 * Gf + 0.14918677 * Bf;
    float Yn = 0.38752654 * Rf + 0.62144744 * Gf - 0.00897398 * Bf;
    float Zn = -0.01584150 * Rf - 0.03412294 * Gf + 1.04996444 * Bf;
    Xn /= 100.0; Yn /= 100.0; Zn /= 100.0;

    return vec3(uProofFromXYZ[0] * Xn + uProofFromXYZ[1] * Yn + uProofFromXYZ[2] * Zn,
                  uProofFromXYZ[3] * Xn + uProofFromXYZ[4] * Yn + uProofFromXYZ[5] * Zn,
                  uProofFromXYZ[6] * Xn + uProofFromXYZ[7] * Yn + uProofFromXYZ[8] * Zn);
}
