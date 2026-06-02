"""Scanner for movie cover capture, reverse search, and registration."""

import argparse
import json
import os
import re
import time
from datetime import datetime
from pathlib import Path

import cv2
import numpy as np
import requests
from dotenv import load_dotenv

load_dotenv()

CAPTURE_DIR = Path(__file__).parent / "captures"
CAPTURE_DIR.mkdir(parents=True, exist_ok=True)

SERPAPI_KEY = os.getenv("SERPAPI_API_KEY", "").strip()
SERPAPI_ENGINE = os.getenv("SERPAPI_ENGINE", "google_lens").strip()
SERPAPI_URL = os.getenv("SERPAPI_URL", "https://serpapi.com/search.json").strip()
IMG_BB_KEY = os.getenv("IMG_BB_API_KEY", "").strip()
IMG_BB_UPLOAD_URL = os.getenv("IMG_BB_UPLOAD_URL", "https://api.imgbb.com/1/upload").strip()
IMG_BB_EXPIRATION_SECONDS = int(os.getenv("IMG_BB_EXPIRATION_SECONDS", "60").strip() or "60")
BACKEND_REGISTER_URL = os.getenv("BACKEND_REGISTER_URL", "http://localhost:8787/api/movies/register").strip()
BACKEND_RESOLVE_URL = os.getenv("BACKEND_RESOLVE_URL", "http://localhost:8787/api/movies/resolve").strip()
COMPARE_ALTERNATIVE_TITLES = os.getenv("COMPARE_ALTERNATIVE_TITLES", "true").strip().lower() in (
    "1",
    "true",
    "yes",
    "on"
)

AUTO_CAPTURE_STABLE_FRAMES = int(os.getenv("AUTO_CAPTURE_STABLE_FRAMES", "6").strip() or "6")
AUTO_CAPTURE_MIN_AREA_RATIO = float(os.getenv("AUTO_CAPTURE_MIN_AREA_RATIO", "0.10").strip() or "0.10")
AUTO_CAPTURE_MAX_AREA_RATIO = float(os.getenv("AUTO_CAPTURE_MAX_AREA_RATIO", "0.88").strip() or "0.88")
AUTO_CAPTURE_MAX_JITTER_PX = float(os.getenv("AUTO_CAPTURE_MAX_JITTER_PX", "32").strip() or "32")
AUTO_CAPTURE_MIN_BRIGHTNESS = float(os.getenv("AUTO_CAPTURE_MIN_BRIGHTNESS", "18").strip() or "18")
AUTO_CAPTURE_MIN_NON_DARK_RATIO = float(os.getenv("AUTO_CAPTURE_MIN_NON_DARK_RATIO", "0.02").strip() or "0.02")
AUTO_CAPTURE_MIN_CONTRAST = float(os.getenv("AUTO_CAPTURE_MIN_CONTRAST", "16").strip() or "16")
AUTO_CAPTURE_MIN_EDGE_DENSITY = float(os.getenv("AUTO_CAPTURE_MIN_EDGE_DENSITY", "0.006").strip() or "0.006")
AUTO_CAPTURE_MIN_LAPLACIAN_VAR = float(os.getenv("AUTO_CAPTURE_MIN_LAPLACIAN_VAR", "12").strip() or "12")


def clean_text(text: str) -> str:
    """Normalize raw text by removing bad characters and collapsing whitespace."""
    text = re.sub(r"[^A-Za-z0-9'&:.,!?()\\ -]+", " ", text or "")
    text = re.sub(r"\s+", " ", text).strip()
    return text


def normalize_title_candidate(text: str) -> str:
    """Clean a reverse-search match into a normalized title candidate."""
    value = clean_text(text)
    value = re.sub(r"\b(blu[- ]?ray|dvd|4k|ultra hd|uhd|steelbook)\b", "", value, flags=re.IGNORECASE)
    value = re.sub(r"\((?:19|20)\d{2}\)", "", value)
    value = re.sub(r"\b(?:19|20)\d{2}\b$", "", value)
    value = re.sub(r"\s+", " ", value).strip(" -|:")
    for sep in (" - ", " | ", " : "):
        if sep in value:
            left = value.split(sep)[0].strip()
            if 2 < len(left) < len(value):
                value = left
    return value[:140].strip()


def is_bad_candidate(text: str) -> bool:
    """Reject title candidates that are too generic or appear to be shopping links."""
    low = text.lower()
    bad_terms = [
        "amazon",
        "ebay",
        "walmart",
        "target",
        "etsy",
        "price",
        "buy",
        "shop",
        "poster",
        "print",
        "canvas",
        "download"
    ]
    if any(term in low for term in bad_terms):
        return True

    words = re.findall(r"[a-zA-Z0-9]+", low)
    if not words:
        return True

    generic_only = {
        "movie",
        "movies",
        "film",
        "films",
        "cinema",
        "poster",
        "cover",
        "title",
        "box"
    }
    if len(words) == 1 and words[0] in generic_only:
        return True
    if len(words) <= 2 and all(word in generic_only for word in words):
        return True

    return False


def detect_format_from_candidates(values: list[str]) -> str:
    """Infer the disc format from reverse-search title candidates."""
    combined = " ".join(values).lower()
    if "blu-ray" in combined or "bluray" in combined or "blu ray" in combined:
        return "Blu-ray"
    if "dvd" in combined:
        return "DVD"
    return "DVD"


def order_quad_points(pts: np.ndarray) -> np.ndarray:
    """Order quad points as top-left, top-right, bottom-right, bottom-left."""
    rect = np.zeros((4, 2), dtype=np.float32)
    s = pts.sum(axis=1)
    rect[0] = pts[np.argmin(s)]
    rect[2] = pts[np.argmax(s)]

    diff = np.diff(pts, axis=1)
    rect[1] = pts[np.argmin(diff)]
    rect[3] = pts[np.argmax(diff)]
    return rect


def detect_cover_quad(frame: np.ndarray) -> tuple[np.ndarray | None, float]:
    """Find a likely rectangular cover quad in the camera frame."""
    gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
    blur = cv2.GaussianBlur(gray, (5, 5), 0)
    edges = cv2.Canny(blur, 40, 130)
    edges = cv2.dilate(edges, np.ones((3, 3), np.uint8), iterations=2)

    contours, _ = cv2.findContours(edges, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)
    frame_area = float(frame.shape[0] * frame.shape[1])

    for contour in sorted(contours, key=cv2.contourArea, reverse=True)[:25]:
        area = cv2.contourArea(contour)
        area_ratio = area / frame_area
        if area_ratio < AUTO_CAPTURE_MIN_AREA_RATIO or area_ratio > AUTO_CAPTURE_MAX_AREA_RATIO:
            continue

        perimeter = cv2.arcLength(contour, True)
        approx = cv2.approxPolyDP(contour, 0.03 * perimeter, True)
        if len(approx) != 4 or not cv2.isContourConvex(approx):
            continue

        quad = order_quad_points(approx.reshape(4, 2).astype(np.float32))

        width_a = np.linalg.norm(quad[2] - quad[3])
        width_b = np.linalg.norm(quad[1] - quad[0])
        height_a = np.linalg.norm(quad[1] - quad[2])
        height_b = np.linalg.norm(quad[0] - quad[3])
        width = max(width_a, width_b)
        height = max(height_a, height_b)
        if width < 40 or height < 40:
            continue

        ratio = width / max(height, 1.0)
        if ratio < 0.28 or ratio > 1.35:
            continue

        return quad, area_ratio

    return None, 0.0


def quad_shift(a: np.ndarray, b: np.ndarray) -> float:
    """Measure the average movement between two quads for stability detection."""
    return float(np.mean(np.linalg.norm(a - b, axis=1)))


def warp_from_quad(frame: np.ndarray, quad: np.ndarray) -> np.ndarray | None:
    """Perspective-transform a detected cover quad into a flat image."""
    (tl, tr, br, bl) = quad
    width_a = np.linalg.norm(br - bl)
    width_b = np.linalg.norm(tr - tl)
    height_a = np.linalg.norm(tr - br)
    height_b = np.linalg.norm(tl - bl)

    max_width = max(1, int(max(width_a, width_b)))
    max_height = max(1, int(max(height_a, height_b)))
    if max_width < 60 or max_height < 60:
        return None

    dst = np.array(
        [[0, 0], [max_width - 1, 0], [max_width - 1, max_height - 1], [0, max_height - 1]],
        dtype=np.float32
    )
    matrix = cv2.getPerspectiveTransform(quad, dst)
    warped = cv2.warpPerspective(frame, matrix, (max_width, max_height))
    return warped


def capture_quality_metrics(image: np.ndarray) -> dict[str, float]:
    """Compute basic image quality metrics used for auto-capture decisions."""
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    max_dimension = max(gray.shape[:2])
    if max_dimension > 640:
        scale = 640 / max_dimension
        gray = cv2.resize(gray, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)

    blur = cv2.GaussianBlur(gray, (3, 3), 0)
    edges = cv2.Canny(blur, 50, 150)
    edge_density = float(np.count_nonzero(edges) / edges.size)
    laplacian_var = float(cv2.Laplacian(gray, cv2.CV_64F).var())

    return {
        "brightness": float(np.mean(gray)),
        "non_dark_ratio": float(np.count_nonzero(gray > 40) / gray.size),
        "contrast": float(np.std(gray)),
        "edge_density": edge_density,
        "laplacian_var": laplacian_var
    }


def has_enough_cover_detail(image: np.ndarray) -> tuple[bool, dict[str, float]]:
    """Check whether the captured cover image meets visibility and detail thresholds."""
    metrics = capture_quality_metrics(image)
    brightness = metrics["brightness"]
    non_dark_ratio = metrics["non_dark_ratio"]
    contrast = metrics["contrast"]
    edge_density = metrics["edge_density"]
    laplacian_var = metrics["laplacian_var"]

    has_visible_content = (
        brightness >= AUTO_CAPTURE_MIN_BRIGHTNESS
        or non_dark_ratio >= AUTO_CAPTURE_MIN_NON_DARK_RATIO
    )
    has_contrast = contrast >= AUTO_CAPTURE_MIN_CONTRAST
    has_edges = (
        edge_density >= AUTO_CAPTURE_MIN_EDGE_DENSITY
        or laplacian_var >= AUTO_CAPTURE_MIN_LAPLACIAN_VAR
    )
    return (has_visible_content and has_contrast and has_edges), metrics


def capture_from_camera() -> Path | None:
    cap = cv2.VideoCapture(0)
    if not cap.isOpened():
        print("Could not open camera.")
        return None

    # Flush stale buffered frames from the previous session
    for _ in range(20):
        cap.read()
    print("Auto-capture mode: align the movie cover corners inside frame. Press SPACE to capture manually, ESC to cancel.")
    stable = 0
    if not cap.isOpened():
        print("Could not open camera.")
        return None

    print("Auto-capture mode: align the movie cover corners inside frame. Press SPACE to capture manually, ESC to cancel.")
    stable = 0
    previous_quad = None
    captured = None

    while True:
        ok, frame = cap.read()
        if not ok:
            break

        # Work on a display copy so we can overlay guidance text and outlines.
        display = frame.copy()
        quad, area_ratio = detect_cover_quad(frame)

        if quad is not None:
            warped = warp_from_quad(frame, quad)
            candidate_image = warped if warped is not None else frame
            has_detail, quality = has_enough_cover_detail(candidate_image)
            contour = quad.astype(np.int32).reshape((-1, 1, 2))
            line_color = (0, 220, 0) if has_detail else (0, 180, 255)
            cv2.polylines(display, [contour], True, line_color, 2)

            if has_detail and previous_quad is not None and quad_shift(previous_quad, quad) <= AUTO_CAPTURE_MAX_JITTER_PX:
                stable += 1
            elif has_detail:
                stable = max(1, stable - 1)
            else:
                # Reset stability if the cover detection is inconsistent.
                stable = max(0, stable - 2)
            previous_quad = quad if has_detail else None

            cv2.putText(
                display,
                f"Aligned: {stable}/{AUTO_CAPTURE_STABLE_FRAMES}" if has_detail else "Need poster detail",
                (20, 36),
                cv2.FONT_HERSHEY_SIMPLEX,
                0.8,
                line_color,
                2,
                cv2.LINE_AA
            )
            cv2.putText(
                display,
                f"Cover area: {area_ratio * 100:.1f}%",
                (20, 66),
                cv2.FONT_HERSHEY_SIMPLEX,
                0.6,
                (0, 220, 0),
                2,
                cv2.LINE_AA
            )
            cv2.putText(
                display,
                f"Detail: lit {quality['non_dark_ratio'] * 100:.1f}%, contrast {quality['contrast']:.1f}, edges {quality['edge_density'] * 100:.2f}%",
                (20, 96),
                cv2.FONT_HERSHEY_SIMPLEX,
                0.55,
                line_color,
                2,
                cv2.LINE_AA
            )

            if has_detail and stable >= AUTO_CAPTURE_STABLE_FRAMES:
                final_image = candidate_image
                timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
                captured = CAPTURE_DIR / f"capture_{timestamp}.jpg"
                cv2.imwrite(str(captured), final_image)
                print(
                    f"Captured automatically: {captured} "
                    f"(contrast={quality['contrast']:.1f}, edges={quality['edge_density'] * 100:.2f}%)"
                )
                break
        else:
            previous_quad = None
            stable = max(0, stable - 2)
            cv2.putText(
                display,
                "Align movie cover corners in frame",
                (20, 36),
                cv2.FONT_HERSHEY_SIMPLEX,
                0.7,
                (80, 180, 255),
                2,
                cv2.LINE_AA
            )

        cv2.putText(
            display,
            "SPACE: capture now  ESC: cancel",
            (20, frame.shape[0] - 20),
            cv2.FONT_HERSHEY_SIMPLEX,
            0.6,
            (220, 220, 220),
            2,
            cv2.LINE_AA
        )

        cv2.imshow("Movie Cover Auto Capture", display)
        key = cv2.waitKey(1) & 0xFF
        if key == 27:
            break
        if key == 32:
            final_image = frame
            if quad is not None:
                warped = warp_from_quad(frame, quad)
                if warped is not None:
                    final_image = warped
            timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
            captured = CAPTURE_DIR / f"capture_{timestamp}.jpg"
            cv2.imwrite(str(captured), final_image)
            print(f"Captured manually: {captured}")
            break

    cap.release()
    cv2.destroyAllWindows()
    return captured


def upload_image_for_reverse_search(image_path: Path) -> tuple[str, str]:
    """Upload a captured image to ImgBB and return the public URL and delete URL."""
    if not IMG_BB_KEY:
        return "", ""

    with image_path.open("rb") as file_data:
        files = {"image": file_data}
        data = {
            "key": IMG_BB_KEY,
            "name": image_path.name,
            "expiration": str(max(60, IMG_BB_EXPIRATION_SECONDS))
        }
        response = requests.post(IMG_BB_UPLOAD_URL, data=data, files=files, timeout=45)

    if response.status_code >= 400:
        print(f"ImgBB upload error: {response.status_code} {response.text[:300]}")
        return "", ""

    payload = response.json()
    data = payload.get("data", {})
    image_url = str(data.get("url", "")).strip()
    delete_url = str(data.get("delete_url", "")).strip()
    return image_url, delete_url


def delete_uploaded_image(delete_url: str, image_url: str) -> None:
    """Attempt to remove an uploaded image from ImgBB when search is complete."""
    if not delete_url:
        print("ImgBB delete_url missing; relying on expiration cleanup.")
        return

    try:
        response = requests.get(delete_url, allow_redirects=True, timeout=20)
        print(f"ImgBB delete_url request status: {response.status_code}")
    except requests.RequestException as exc:
        print(f"ImgBB delete call failed: {exc}")

    if image_url:
        try:
            verify = requests.head(image_url, allow_redirects=True, timeout=20)
            if verify.status_code < 400:
                print(
                    f"Warning: image URL still reachable (HTTP {verify.status_code}). "
                    "It may be CDN cache; expiration fallback is active."
                )
            else:
                print(f"ImgBB image URL no longer reachable (HTTP {verify.status_code}).")
        except requests.RequestException:
            pass


def reverse_search_candidates(image_path: Path) -> list[str]:
    """Use SerpApi to reverse-search the image and return cleaned title candidates."""
    if not SERPAPI_KEY:
        raise RuntimeError("SERPAPI_API_KEY not set in scanner/.env")

    public_image_url, delete_url = upload_image_for_reverse_search(image_path)
    if not public_image_url:
        raise RuntimeError("Could not upload image for reverse search.")

    weighted: list[tuple[int, str]] = []
    try:
        params = {
            "engine": SERPAPI_ENGINE or "google_lens",
            "url": public_image_url,
            "type": "all",
            "no_cache": "true",
            "api_key": SERPAPI_KEY
        }
        response = requests.get(SERPAPI_URL, params=params, timeout=45)
        if response.status_code >= 400:
            raise RuntimeError(f"SerpApi reverse search error {response.status_code}: {response.text[:300]}")

        data = response.json()
        sources = [
            (0, [data.get("knowledge_graph", {}).get("title", "")]),
            (1, [x.get("title", "") for x in data.get("exact_matches", []) if isinstance(x, dict)]),
            (2, [x.get("title", "") for x in data.get("visual_matches", []) if isinstance(x, dict)]),
            (3, [x.get("query", "") for x in data.get("related_content", []) if isinstance(x, dict)])
        ]

        for weight, values in sources:
            for raw in values:
                candidate = normalize_title_candidate(str(raw))
                if not candidate or len(candidate) < 2:
                    continue
                if is_bad_candidate(candidate):
                    continue
                weighted.append((weight, candidate))
    finally:
        delete_uploaded_image(delete_url, public_image_url)

    if not weighted:
        return []

    weighted.sort(key=lambda item: (item[0], len(item[1])))

    deduped: list[str] = []
    seen = set()
    for _, candidate in weighted:
        key = candidate.lower()
        if key in seen:
            continue
        seen.add(key)
        deduped.append(candidate)
    return deduped[:14]


def resolve_candidate(title: str) -> dict | None:
    """Ask the backend to resolve a title candidate to a TMDB movie entry."""
    payload = {"title": title, "compareAlternativeTitles": COMPARE_ALTERNATIVE_TITLES}
    response = requests.post(BACKEND_RESOLVE_URL, json=payload, timeout=30)
    if response.status_code == 200:
        data = response.json()
        movie = data.get("movie") or {}
        if movie.get("tmdbId"):
            return movie
        return None
    if response.status_code in (400, 404):
        return None
    raise RuntimeError(f"Resolve API error {response.status_code}: {response.text}")


def resolve_candidates(candidates: list[str]) -> list[dict]:
    """Resolve multiple title candidates and deduplicate by TMDB ID."""
    resolved = []
    seen_tmdb_ids = set()

    for candidate in candidates:
        movie = resolve_candidate(candidate)
        if not movie:
            continue
        tmdb_id = int(movie.get("tmdbId") or 0)
        if not tmdb_id or tmdb_id in seen_tmdb_ids:
            continue

        movie["_candidate"] = candidate
        resolved.append(movie)
        seen_tmdb_ids.add(tmdb_id)
    return resolved


def load_image_from_url(url: str) -> np.ndarray | None:
    """Fetch an image from a URL and decode it for similarity matching."""
    try:
        response = requests.get(url, timeout=25)
        if response.status_code >= 400:
            return None
        data = np.frombuffer(response.content, dtype=np.uint8)
        image = cv2.imdecode(data, cv2.IMREAD_COLOR)
        return image
    except requests.RequestException:
        return None


def preprocess_similarity_image(image: np.ndarray) -> np.ndarray:
    """Prepare two images for histogram and ORB similarity comparison."""
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    resized = cv2.resize(gray, (320, 480), interpolation=cv2.INTER_AREA)
    return cv2.equalizeHist(resized)


def histogram_similarity(a: np.ndarray, b: np.ndarray) -> float:
    """Score how similar two images are using a grayscale histogram correlation."""
    hist_a = cv2.calcHist([a], [0], None, [64], [0, 256])
    hist_b = cv2.calcHist([b], [0], None, [64], [0, 256])
    cv2.normalize(hist_a, hist_a)
    cv2.normalize(hist_b, hist_b)
    corr = cv2.compareHist(hist_a, hist_b, cv2.HISTCMP_CORREL)
    return float((corr + 1.0) * 50.0)


def orb_similarity(a: np.ndarray, b: np.ndarray) -> float:
    """Score visual similarity between two images using ORB feature matching."""
    orb = cv2.ORB_create(nfeatures=1400)
    kp1, des1 = orb.detectAndCompute(a, None)
    kp2, des2 = orb.detectAndCompute(b, None)
    if des1 is None or des2 is None or not kp1 or not kp2:
        return -1.0

    matcher = cv2.BFMatcher(cv2.NORM_HAMMING, crossCheck=True)
    matches = matcher.match(des1, des2)
    if not matches:
        return -1.0

    matches = sorted(matches, key=lambda m: m.distance)
    top = matches[: min(120, len(matches))]
    good = [m for m in top if m.distance < 58]
    good_ratio = len(good) / max(1, len(top))
    mean_distance = sum(m.distance for m in top) / max(1, len(top))
    distance_score = max(0.0, 100.0 - mean_distance)
    return good_ratio * 70.0 + distance_score * 0.30


def cover_similarity_score(captured_image: np.ndarray, poster_image: np.ndarray) -> float:
    """Combine histogram and ORB similarity to evaluate poster match quality."""
    a = preprocess_similarity_image(captured_image)
    b = preprocess_similarity_image(poster_image)

    hist_score = histogram_similarity(a, b)
    orb_score = orb_similarity(a, b)
    if orb_score < 0:
        return hist_score * 0.6
    return hist_score * 0.35 + orb_score * 0.65


def select_best_resolved_movie(image_path: Path, resolved_movies: list[dict]) -> tuple[dict, list[tuple[float, dict]]]:
    """Choose the best resolved movie by comparing the captured cover to poster images."""
    captured_image = cv2.imread(str(image_path), cv2.IMREAD_COLOR)
    if captured_image is None:
        raise RuntimeError(f"Could not read captured image: {image_path}")

    scored: list[tuple[float, dict]] = []
    for movie in resolved_movies:
        poster_url = str(movie.get("posterUrl") or "").strip()
        if not poster_url:
            continue

        poster_image = load_image_from_url(poster_url)
        if poster_image is None:
            continue

        score = cover_similarity_score(captured_image, poster_image)
        scored.append((score, movie))

    if scored:
        scored.sort(key=lambda item: item[0], reverse=True)
        return scored[0][1], scored

    return resolved_movies[0], []


def register_movie(tmdb_id: int, title: str, movie_format: str) -> dict:
    """Register the chosen movie with the backend library service."""
    payload = {
        "tmdbId": tmdb_id,
        "title": title,
        "format": movie_format,
        "compareAlternativeTitles": COMPARE_ALTERNATIVE_TITLES
    }
    response = requests.post(BACKEND_REGISTER_URL, json=payload, timeout=30)
    if response.status_code >= 400:
        raise RuntimeError(f"Backend error {response.status_code}: {response.text}")
    return response.json()


def process_image(image_path: Path) -> dict:
    """Process a static image: reverse-search, resolveTMDB, and register the match."""
    candidates = reverse_search_candidates(image_path)
    if not candidates:
        raise RuntimeError("No usable title candidates found from reverse image search.")

    detected_format = detect_format_from_candidates(candidates)
    print(f"Detected format: {detected_format}")
    print("Reverse-search title candidates:")
    for item in candidates:
        print(f"- {item}")

    resolved = resolve_candidates(candidates)
    if not resolved:
        raise RuntimeError("No exact TMDB title matches found from reverse-search candidates.")

    chosen, scored = select_best_resolved_movie(image_path, resolved)
    print("Resolved TMDB options:")
    if scored:
        for score, movie in scored[:10]:
            print(f"- {movie.get('title')} (score={score:.2f}, from='{movie.get('_candidate', '')}')")
    else:
        for movie in resolved[:10]:
            print(f"- {movie.get('title')} (from='{movie.get('_candidate', '')}')")

    chosen_tmdb_id = int(chosen.get("tmdbId") or 0)
    chosen_title = clean_text(str(chosen.get("title") or ""))
    if not chosen_tmdb_id or not chosen_title:
        raise RuntimeError("Could not select a valid resolved movie.")

    result = register_movie(chosen_tmdb_id, chosen_title, detected_format)
    print(f"Selected title: {chosen_title}")
    print("Registered successfully:")
    print(json.dumps(result, indent=2))
    return result


def run_camera_loop(once: bool = False) -> None:
    """Run the camera scan loop until user cancels or a single scan completes."""
    print("Continuous scan mode active. Press ESC in camera view to stop scanning.")
    successful_scans = 0

    while True:
        captured = capture_from_camera()
        if not captured:
            print(f"Scanner stopped. Successful scans: {successful_scans}")
            return

        try:
            process_image(captured)
            successful_scans += 1
            print(f"Scan complete ({successful_scans}). Ready for next movie...")
            time.sleep(1.5)  # Let the user physically move the cover away
        except Exception as exc:
            print(f"Scan failed: {exc}")
            print("Returning to camera for next attempt...")

        if once:
            print(f"Single-scan mode finished. Successful scans: {successful_scans}")
            return


def main() -> None:
    """Command-line entry point for image or camera-based scanning."""
    parser = argparse.ArgumentParser(description="Scan movie covers and register them in the movie library.")
    parser.add_argument("--image", type=str, help="Optional path to an existing image file.")
    parser.add_argument(
        "--once",
        action="store_true",
        help="Camera mode: scan one movie and exit (default is continuous loop)."
    )
    args = parser.parse_args()

    if args.image:
        image_path = Path(args.image).expanduser().resolve()
        if not image_path.exists():
            raise FileNotFoundError(f"Image not found: {image_path}")
        process_image(image_path)
        return

    run_camera_loop(once=args.once)


if __name__ == "__main__":
    main()
