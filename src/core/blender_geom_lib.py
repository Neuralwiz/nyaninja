"""Domain-agnostic Blender geometry operators for the existing NyaNinja bridge.

Adapted from the verified Linux Blender 4.3.2 reference library general_geom.py.
These operators construct tubes, fused manifolds, ground contact, interlocking
chains, suspended payloads, procedural surfaces and BVH measurements. They do
not encode a tree, creature or other object recipe.
"""
import hashlib
import json
import math

import bmesh
import bpy
from mathutils import Matrix, Vector, noise
from mathutils.bvhtree import BVHTree

try:
    import numpy as np
except ImportError:
    np = None


def eval_catmull_rom(points, t):
    n = len(points)
    if n == 0:
        return Vector((0.0, 0.0, 0.0))
    if n == 1:
        return points[0].copy()
    if n == 2:
        return points[0].lerp(points[1], max(0.0, min(1.0, t)))
    t = max(0.0, min(1.0, t))
    seg_count = n - 1
    scaled = t * seg_count
    idx = min(int(scaled), seg_count - 1)
    u = scaled - idx
    p0 = points[max(0, idx - 1)]
    p1 = points[idx]
    p2 = points[min(n - 1, idx + 1)]
    p3 = points[min(n - 1, idx + 2)]
    u2 = u * u
    u3 = u2 * u
    return 0.5 * (
        (2.0 * p1)
        + (-p0 + p2) * u
        + (2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3) * u2
        + (-p0 + 3.0 * p1 - 3.0 * p2 + p3) * u3
    )


def eval_scalar_spline(values, t):
    n = len(values)
    if n == 0:
        return 0.1
    if n == 1:
        return float(values[0])
    t = max(0.0, min(1.0, t))
    scaled = t * (n - 1)
    idx = min(int(scaled), n - 2)
    u = scaled - idx
    u_s = u * u * (3.0 - 2.0 * u)
    return float(values[idx] * (1.0 - u_s) + values[idx + 1] * u_s)


def compute_parallel_transport_frames(positions):
    n = len(positions)
    tangents = []
    for i in range(n):
        if i == 0:
            tan = positions[1] - positions[0]
        elif i == n - 1:
            tan = positions[-1] - positions[-2]
        else:
            tan = positions[i + 1] - positions[i - 1]
        if tan.length < 1e-8:
            tan = Vector((0.0, 0.0, 1.0))
        else:
            tan = tan.normalized()
        tangents.append(tan)
    ref = Vector((0.0, 0.0, 1.0))
    if abs(tangents[0].dot(ref)) > 0.92:
        ref = Vector((1.0, 0.0, 0.0))
    n0 = tangents[0].cross(ref).normalized()
    b0 = tangents[0].cross(n0).normalized()
    normals = [n0]
    binormals = [b0]
    for i in range(1, n):
        t_prev = tangents[i - 1]
        t_curr = tangents[i]
        axis = t_prev.cross(t_curr)
        if axis.length < 1e-7:
            n_curr = normals[-1].copy()
        else:
            axis.normalize()
            dot = max(-1.0, min(1.0, t_prev.dot(t_curr)))
            angle = math.acos(dot)
            rot = Matrix.Rotation(angle, 3, axis)
            n_curr = (rot @ normals[-1]).normalized()
        n_curr = (n_curr - t_curr * n_curr.dot(t_curr)).normalized()
        b_curr = t_curr.cross(n_curr).normalized()
        normals.append(n_curr)
        binormals.append(b_curr)
    return tangents, normals, binormals


def solve_ground_contact_points(points, radii, z_plane=0.0, embed_fraction=0.35):
    pts = [Vector(p) for p in points]
    if len(pts) < 2:
        return [(p.x, p.y, p.z) for p in pts], None
    end_r = float(radii[-1] if radii else 0.08)
    tan = pts[-1] - pts[-2]
    tz = abs(tan.z) / max(1e-6, tan.length)
    horiz_factor = math.sqrt(max(0.0, 1.0 - tz * tz))
    target_end_z = z_plane + end_r * horiz_factor * (1.0 - embed_fraction) - 0.015 * tz
    pts[-1].z = target_end_z
    if len(pts) >= 3:
        min_penult_z = z_plane + max(0.03, float(radii[-2] if len(radii) > 1 else end_r) * 0.9)
        if pts[-2].z < min_penult_z:
            pts[-2].z = min_penult_z
    target = {
        "x": float(pts[-1].x),
        "y": float(pts[-1].y),
        "z": float(z_plane),
        "radius": float(end_r),
    }
    return [(p.x, p.y, p.z) for p in pts], target


def append_tube_to_bmesh(bm, points, radii, length_segments=16, radial_segments=12,
                         flute_freq=0, flute_amp=0.0, twist_turns=0.0, noise_amp=0.0,
                         noise_scale=1.8, eccentricity=1.0, start_flare=0.0, end_flare=0.0,
                         cap_start=True, cap_end=True):
    ctrl_pts = [Vector(p) for p in points]
    steps = max(4, int(length_segments))
    rad_segs = max(6, int(radial_segments))
    positions = []
    sampled_radii = []
    ts = []
    for i in range(steps + 1):
        t = i / steps
        ts.append(t)
        positions.append(eval_catmull_rom(ctrl_pts, t))
        r = eval_scalar_spline(radii, t)
        if start_flare > 0.0 and t < 0.25:
            f = (1.0 - t / 0.25) ** 2
            r *= 1.0 + start_flare * f
        if end_flare > 0.0 and t > 0.75:
            f = ((t - 0.75) / 0.25) ** 2
            r *= 1.0 + end_flare * f
        sampled_radii.append(max(0.004, r))
    _, normals, binormals = compute_parallel_transport_frames(positions)
    rings = []
    for pos, r, n_vec, b_vec, t in zip(positions, sampled_radii, normals, binormals, ts):
        ring = []
        twist = twist_turns * 2.0 * math.pi * t
        for j in range(rad_segs):
            theta = (2.0 * math.pi * j / rad_segs) + twist
            ca = math.cos(theta)
            sa = math.sin(theta)
            local_r = r
            if flute_freq > 0 and flute_amp > 0.0:
                flute = math.sin(flute_freq * theta + 1.3 * math.sin(t * math.pi * 2.0))
                local_r *= 1.0 + flute_amp * flute
            dir_vec = (n_vec * (ca * eccentricity) + b_vec * sa)
            v_pos = pos + dir_vec * local_r
            if noise_amp > 0.0:
                n_val = noise.noise(v_pos * noise_scale)
                v_pos += dir_vec.normalized() * (n_val * noise_amp * r)
            ring.append(bm.verts.new(v_pos))
        rings.append(ring)
    for i in range(len(rings) - 1):
        r0 = rings[i]
        r1 = rings[i + 1]
        for j in range(rad_segs):
            jn = (j + 1) % rad_segs
            try:
                bm.faces.new((r0[j], r0[jn], r1[jn], r1[j]))
            except ValueError:
                pass
    if cap_start and rings:
        center = bm.verts.new(positions[0])
        r0 = rings[0]
        for j in range(rad_segs):
            jn = (j + 1) % rad_segs
            try:
                bm.faces.new((center, r0[jn], r0[j]))
            except ValueError:
                pass
    if cap_end and rings:
        center = bm.verts.new(positions[-1])
        r_end = rings[-1]
        for j in range(rad_segs):
            jn = (j + 1) % rad_segs
            try:
                bm.faces.new((center, r_end[j], r_end[jn]))
            except ValueError:
                pass


def _mesh_from_bmesh(name, bm):
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def _select_only(obj):
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj


def apply_voxel_unify(obj, voxel_size=0.045, smooth_iterations=3, smooth_factor=0.5,
                      clamp_ground_z=None, surface_displace_strength=0.0,
                      surface_displace_scale=0.35, uv_unwrap=True):
    _select_only(obj)
    remesh = obj.modifiers.new(name="ManifoldRemesh", type="REMESH")
    remesh.mode = "VOXEL"
    remesh.voxel_size = max(0.012, min(0.12, float(voxel_size)))
    remesh.adaptivity = 0.0
    if hasattr(remesh, "use_smooth_shade"):
        remesh.use_smooth_shade = True
    bpy.ops.object.modifier_apply(modifier=remesh.name)
    if smooth_iterations > 0:
        smooth = obj.modifiers.new(name="JunctionSmooth", type="SMOOTH")
        smooth.factor = smooth_factor
        smooth.iterations = int(smooth_iterations)
        bpy.ops.object.modifier_apply(modifier=smooth.name)
    if surface_displace_strength > 0.0:
        tex = bpy.data.textures.new(obj.name + "DispTex", type="CLOUDS")
        tex.noise_scale = surface_displace_scale
        tex.noise_depth = 3
        disp = obj.modifiers.new(name="MacroSurface", type="DISPLACE")
        disp.texture = tex
        disp.texture_coords = "OBJECT"
        disp.strength = float(surface_displace_strength)
        disp.mid_level = 0.5
        bpy.ops.object.modifier_apply(modifier=disp.name)
    if clamp_ground_z is not None:
        clamp_mesh_to_ground(obj, float(clamp_ground_z))
    obj = cleanup_micro_specks(obj) or obj
    if uv_unwrap:
        _select_only(obj)
        bpy.ops.object.mode_set(mode="EDIT")
        bpy.ops.mesh.select_all(action="SELECT")
        bpy.ops.uv.smart_project(angle_limit=math.radians(66.0))
        bpy.ops.object.mode_set(mode="OBJECT")
    for poly in obj.data.polygons:
        poly.use_smooth = True
    return obj


def clamp_mesh_to_ground(obj, z_plane=0.0):
    mesh = obj.data
    matrix = obj.matrix_world
    inverse = matrix.inverted()
    for vertex in mesh.vertices:
        world = matrix @ vertex.co
        if world.z < z_plane:
            world.z = z_plane
            vertex.co = inverse @ world
    mesh.update()


def cleanup_micro_specks(obj, min_verts=12):
    keep_name = obj.name
    _select_only(obj)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.mesh.separate(type="LOOSE")
    bpy.ops.object.mode_set(mode="OBJECT")
    pieces = [item for item in bpy.context.selected_objects if item.type == "MESH"]
    if len(pieces) <= 1:
        return obj
    pieces.sort(key=lambda item: len(item.data.vertices), reverse=True)
    keep = pieces[0]
    substantial = []
    for extra in pieces[1:]:
        if extra == keep:
            continue
        if len(extra.data.vertices) < min_verts:
            bpy.data.objects.remove(extra, do_unlink=True)
        else:
            substantial.append(extra)
    keep = bpy.data.objects.get(keep.name) or keep
    if substantial:
        bpy.ops.object.select_all(action="DESELECT")
        keep.select_set(True)
        for extra in substantial:
            current = bpy.data.objects.get(extra.name)
            if current and current.type == "MESH":
                current.select_set(True)
        bpy.context.view_layer.objects.active = keep
        remaining = [item for item in bpy.context.selected_objects if item.type == "MESH"]
        if len(remaining) > 1:
            bpy.ops.object.join()
            keep = bpy.context.active_object
    if keep and keep.name != keep_name:
        keep.name = keep_name
    return keep


def annotate_fused_presence(obj, fused):
    marked = []
    if obj is None or obj.type != "MESH" or not obj.data:
        return [{**item, "present": False} for item in fused]
    verts = [obj.matrix_world @ vertex.co for vertex in obj.data.vertices]
    for item in fused:
        points = item.get("points") if isinstance(item, dict) else None
        radii = item.get("radii") if isinstance(item, dict) else None
        radius = 0.12
        if isinstance(radii, list) and radii:
            radius = max(0.08, max(float(value) for value in radii) * 2.2)
        present = False
        if isinstance(points, list) and verts:
            for point in points:
                if not isinstance(point, (list, tuple)) or len(point) < 3:
                    continue
                target = Vector((float(point[0]), float(point[1]), float(point[2])))
                if any((vertex - target).length <= radius for vertex in verts):
                    present = True
                    break
        marked.append({**item, "present": present})
    return marked


def build_tube_object(name, points, radii, **kwargs):
    bm = bmesh.new()
    append_tube_to_bmesh(bm, points, radii, **kwargs)
    obj = _mesh_from_bmesh(name, bm)
    for poly in obj.data.polygons:
        poly.use_smooth = True
    return obj


def build_loft_object(name, profiles, close_caps=True):
    rings_in = []
    for profile in profiles:
        rings_in.append([Vector(point) for point in profile])
    if len(rings_in) < 2:
        raise ValueError("BLENDER_LOFT_INVALID")
    width = len(rings_in[0])
    if width < 3 or any(len(ring) != width for ring in rings_in):
        raise ValueError("BLENDER_LOFT_INVALID")
    bm = bmesh.new()
    rings = [[bm.verts.new(point) for point in ring] for ring in rings_in]
    for index in range(len(rings) - 1):
        lower, upper = rings[index], rings[index + 1]
        for cursor in range(width):
            nxt = (cursor + 1) % width
            try:
                bm.faces.new((lower[cursor], lower[nxt], upper[nxt], upper[cursor]))
            except ValueError:
                pass
    if close_caps:
        try:
            bm.faces.new(list(reversed(rings[0])))
        except ValueError:
            pass
        try:
            bm.faces.new(rings[-1])
        except ValueError:
            pass
    obj = _mesh_from_bmesh(name, bm)
    for poly in obj.data.polygons:
        poly.use_smooth = True
    return obj


def build_skeleton_object(name, segments, voxel_size=0.045, clamp_ground_z=0.0,
                          surface_displace_strength=0.012):
    bm = bmesh.new()
    fused = []
    for spec in segments:
        points = spec.get("points") or []
        radii = spec.get("radii") or [0.08, 0.05]
        if spec.get("role") == "support_limb":
            points, _target = solve_ground_contact_points(points, radii, z_plane=clamp_ground_z or 0.0)
        append_tube_to_bmesh(
            bm,
            points,
            radii,
            length_segments=int(spec.get("lengthSegments", 16)),
            radial_segments=int(spec.get("radialSegments", 12)),
            flute_freq=int(spec.get("fluteFreq", 0)),
            flute_amp=float(spec.get("fluteAmp", 0.0)),
            twist_turns=float(spec.get("twistTurns", 0.0)),
            noise_amp=float(spec.get("noiseAmp", 0.0)),
            start_flare=float(spec.get("startFlare", 0.0)),
            end_flare=float(spec.get("endFlare", 0.0)),
        )
        fused.append({
            "name": spec.get("name"),
            "semanticId": spec.get("semanticId") or spec.get("name"),
            "role": spec.get("role") or "structural",
            "points": points,
            "radii": radii,
        })
    obj = _mesh_from_bmesh(name, bm)
    obj = apply_voxel_unify(
        obj,
        voxel_size=voxel_size,
        clamp_ground_z=clamp_ground_z,
        surface_displace_strength=surface_displace_strength,
    ) or obj
    obj["fusedParts"] = json.dumps(fused, separators=(",", ":"))
    return obj, fused


def _create_oval_link_bmesh(bm, center, length, width, wire_radius, rotate_z_90,
                            ring_steps=18, tube_steps=8):
    half_straight = max(0.001, (length - width) * 0.5)
    arc_r = width * 0.5
    path = []
    for i in range(ring_steps):
        angle = (i / ring_steps) * 2.0 * math.pi
        ca = math.cos(angle)
        sa = math.sin(angle)
        x = arc_r * ca
        z = (half_straight + arc_r) * sa
        if abs(sa) < 0.7:
            x *= 1.04
        pt = Vector((x, 0.0, z))
        if rotate_z_90:
            pt = Vector((0.0, pt.x, pt.z))
        path.append(center + pt)
    n = len(path)
    rings = []
    for i in range(n):
        p_prev = path[(i - 1) % n]
        p_curr = path[i]
        p_next = path[(i + 1) % n]
        tan = (p_next - p_prev).normalized()
        out_ref = Vector((0.0, 1.0, 0.0)) if not rotate_z_90 else Vector((1.0, 0.0, 0.0))
        norm = tan.cross(out_ref)
        if norm.length < 1e-8:
            norm = Vector((1.0, 0.0, 0.0))
        else:
            norm.normalize()
        binorm = tan.cross(norm).normalized()
        ring = []
        for j in range(tube_steps):
            phi = 2.0 * math.pi * j / tube_steps
            offset = (norm * math.cos(phi) + binorm * math.sin(phi)) * wire_radius
            ring.append(bm.verts.new(p_curr + offset))
        rings.append(ring)
    for i in range(n):
        r0 = rings[i]
        r1 = rings[(i + 1) % n]
        for j in range(tube_steps):
            jn = (j + 1) % tube_steps
            try:
                bm.faces.new((r0[j], r0[jn], r1[jn], r1[j]))
            except ValueError:
                pass


def build_chain_object(name, top_anchor, drop_length, link_length=0.068, link_width=0.036,
                       wire_radius=0.0075, anchor_collar_radius=0.048):
    bm = bmesh.new()
    top_anchor = Vector(top_anchor)
    _create_oval_link_bmesh(
        bm,
        center=top_anchor + Vector((0.0, 0.0, 0.005)),
        length=anchor_collar_radius * 2.0,
        width=anchor_collar_radius * 1.45,
        wire_radius=wire_radius * 1.35,
        rotate_z_90=False,
        ring_steps=16,
        tube_steps=8,
    )
    pitch = max(0.012, link_length - 2.4 * wire_radius)
    usable_drop = max(pitch * 2.0, drop_length - anchor_collar_radius * 0.6)
    link_count = max(3, int(round(usable_drop / pitch)))
    actual_pitch = usable_drop / link_count
    z_start = top_anchor.z - anchor_collar_radius * 0.55
    for idx in range(link_count):
        z_c = z_start - (idx + 0.5) * actual_pitch
        _create_oval_link_bmesh(
            bm,
            center=Vector((top_anchor.x, top_anchor.y, z_c)),
            length=link_length,
            width=link_width,
            wire_radius=wire_radius,
            rotate_z_90=(idx % 2 == 1),
        )
    bottom_pt = Vector((top_anchor.x, top_anchor.y, z_start - link_count * actual_pitch))
    obj = _mesh_from_bmesh(name, bm)
    for poly in obj.data.polygons:
        poly.use_smooth = True
    return obj, bottom_pt, link_count


def attach_chain_to_parent(chain, parent, max_gap=1.6):
    if chain is None or parent is None or chain.type != "MESH" or parent.type != "MESH":
        return chain
    depsgraph = bpy.context.evaluated_depsgraph_get()
    bvh = BVHTree.FromObject(parent, depsgraph)
    corners = [chain.matrix_world @ Vector(corner) for corner in chain.bound_box]
    top = Vector((
        sum(point.x for point in corners) / 8.0,
        sum(point.y for point in corners) / 8.0,
        max(point.z for point in corners),
    ))
    inverse = parent.matrix_world.inverted()
    top_z = max((chain.matrix_world @ vertex.co).z for vertex in chain.data.vertices)
    nearest = 999.0
    surface = None
    for vertex in chain.data.vertices:
        world = chain.matrix_world @ vertex.co
        if world.z < top_z - 0.04:
            continue
        candidate = bvh.find_nearest(inverse @ world)
        if candidate and candidate[0] is not None and candidate[3] is not None and candidate[3] < nearest:
            nearest = candidate[3]
            surface = parent.matrix_world @ candidate[0]
            top = world
    if surface is None or nearest <= 0.012 or nearest > max_gap:
        return chain
    direction = top - surface
    if direction.length < 1e-5:
        return chain
    start = surface + direction.normalized() * 0.004
    end = top - direction.normalized() * 0.004
    stub = build_tube_object(
        chain.name + "Mount",
        [(start.x, start.y, start.z), (end.x, end.y, end.z)],
        [0.016, 0.012],
        length_segments=6,
        radial_segments=8,
    )
    _select_only(chain)
    stub.select_set(True)
    bpy.context.view_layer.objects.active = chain
    bpy.ops.object.join()
    joined = bpy.context.active_object
    joined.name = chain.name
    return joined


def _add_lathe(bm, origin, profile_rz, segs):
    rings = []
    for rad, z in profile_rz:
        ring = []
        for j in range(segs):
            a = 2.0 * math.pi * j / segs
            ring.append(bm.verts.new(Vector((
                origin.x + rad * math.cos(a),
                origin.y + rad * math.sin(a),
                z,
            ))))
        rings.append(ring)
    for i in range(len(rings) - 1):
        r0, r1 = rings[i], rings[i + 1]
        for j in range(segs):
            jn = (j + 1) % segs
            try:
                bm.faces.new((r0[j], r0[jn], r1[jn], r1[j]))
            except ValueError:
                pass
    c_top = bm.verts.new(Vector((origin.x, origin.y, profile_rz[0][1])))
    c_bot = bm.verts.new(Vector((origin.x, origin.y, profile_rz[-1][1])))
    for j in range(segs):
        jn = (j + 1) % segs
        try:
            bm.faces.new((c_top, rings[0][j], rings[0][jn]))
            bm.faces.new((c_bot, rings[-1][jn], rings[-1][j]))
        except ValueError:
            pass


def build_suspended_payload(name, hook_point, height=0.28, radius=0.11, sides=6,
                            style="ribbed_enclosure"):
    hook_point = Vector(hook_point)
    h = float(height)
    r = float(radius)
    sides = max(4, int(sides))
    bail_r = 0.026
    cap_height = 0.08
    finial_length = 0.07
    cap_top_z = hook_point.z - bail_r * 1.15
    body_top_z = cap_top_z - cap_height
    body_bot_z = body_top_z - h
    finial_bot_z = body_bot_z - finial_length
    body_mid_z = 0.5 * (body_top_z + body_bot_z)
    objs = {}

    bm_frame = bmesh.new()
    _create_oval_link_bmesh(
        bm_frame,
        center=Vector((hook_point.x, hook_point.y, hook_point.z - bail_r * 0.5)),
        length=bail_r * 2.2,
        width=bail_r * 1.7,
        wire_radius=0.009,
        rotate_z_90=False,
        ring_steps=14,
        tube_steps=8,
    )
    cap_profile = [
        (0.012, cap_top_z + 0.012),
        (r * 0.34, cap_top_z - cap_height * 0.12),
        (r * 0.42, cap_top_z - cap_height * 0.28),
        (r * 0.86, cap_top_z - cap_height * 0.65),
        (r * 1.24, body_top_z + 0.012),
        (r * 1.22, body_top_z - 0.008),
        (r * 0.98, body_top_z - 0.018),
    ]
    _add_lathe(bm_frame, hook_point, cap_profile, sides)
    base_profile = [
        (r * 0.92, body_bot_z + 0.018),
        (r * 1.06, body_bot_z + 0.005),
        (r * 0.98, body_bot_z - 0.018),
        (r * 0.56, body_bot_z - 0.032),
        (r * 0.22, body_bot_z - finial_length * 0.52),
        (r * 0.26, body_bot_z - finial_length * 0.62),
        (0.006, finial_bot_z),
    ]
    _add_lathe(bm_frame, hook_point, base_profile, sides)
    if style != "beacon_weight":
        for j in range(sides):
            a = 2.0 * math.pi * j / sides
            ca, sa = math.cos(a), math.sin(a)
            rib_pts = []
            for k in range(7):
                u = k / 6.0
                z = body_top_z * (1.0 - u) + body_bot_z * u
                bulge = 1.0 + 0.14 * math.sin(u * math.pi)
                rad = r * (0.98 * (1.0 - u) + 0.88 * u) * bulge
                rib_pts.append((hook_point.x + rad * ca, hook_point.y + rad * sa, z))
            append_tube_to_bmesh(bm_frame, rib_pts, [0.01, 0.009, 0.01], length_segments=8, radial_segments=6)
    objs["frame"] = _mesh_from_bmesh(name + "_Frame", bm_frame)

    bm_glass = bmesh.new()
    g_profile = [
        (r * 1.04, body_top_z + 0.004),
        (r * 1.08, body_top_z - h * 0.30),
        (r * 1.06, body_top_z - h * 0.65),
        (r * 0.98, body_bot_z + 0.004),
    ]
    g_rings = []
    for rad, z in g_profile:
        ring = []
        for j in range(sides):
            a = 2.0 * math.pi * j / sides
            ring.append(bm_glass.verts.new(Vector((
                hook_point.x + rad * math.cos(a),
                hook_point.y + rad * math.sin(a),
                z,
            ))))
        g_rings.append(ring)
    for i in range(len(g_rings) - 1):
        r0, r1 = g_rings[i], g_rings[i + 1]
        for j in range(sides):
            jn = (j + 1) % sides
            try:
                bm_glass.faces.new((r0[j], r0[jn], r1[jn], r1[j]))
            except ValueError:
                pass
    objs["glass"] = _mesh_from_bmesh(name + "_Glass", bm_glass)

    bm_core = bmesh.new()
    res = bmesh.ops.create_uvsphere(bm_core, u_segments=12, v_segments=8, radius=1.0)
    core_radius = r * 0.86
    core_height = h * 0.82
    for v in res["verts"]:
        p = v.co.copy()
        taper = 0.65 if p.z > 0 else 1.0
        v.co = Vector((
            hook_point.x + p.x * core_radius * (1.0 - 0.35 * max(0.0, p.z)) * taper,
            hook_point.y + p.y * core_radius * (1.0 - 0.35 * max(0.0, p.z)) * taper,
            body_mid_z + p.z * (core_height * 0.5),
        ))
    objs["core"] = _mesh_from_bmesh(name + "_Core", bm_core)
    for poly in objs["core"].data.polygons:
        poly.use_smooth = True

    light_data = bpy.data.lights.new(name=name + "_Light", type="POINT")
    light_data.energy = 55.0
    light_data.color = (1.0, 0.58, 0.22)
    light_obj = bpy.data.objects.new(name + "_Light", light_data)
    light_obj.location = Vector((hook_point.x, hook_point.y, body_mid_z))
    bpy.context.scene.collection.objects.link(light_obj)
    objs["light"] = light_obj
    objs["hook"] = [hook_point.x, hook_point.y, hook_point.z]
    objs["height"] = h + cap_height + finial_length + bail_r
    return objs


def find_clear_suspension_anchor(parent_obj, desired_anchor, drop_length, payload_radius,
                                 payload_height, min_clearance_m=0.08):
    depsgraph = bpy.context.evaluated_depsgraph_get()
    bvh = BVHTree.FromObject(parent_obj, depsgraph)
    inv_mat = parent_obj.matrix_world.inverted()
    mat = parent_obj.matrix_world
    desired_anchor = Vector(desired_anchor)

    def eval_anchor(pt_world, d_len):
        hit = bvh.find_nearest(inv_mat @ pt_world)
        loc = hit[0] if hit else None
        normal = hit[1] if hit else None
        if loc is None:
            return Vector(pt_world), 0.0
        nearest_w = mat @ loc
        outward = Vector((pt_world.x, pt_world.y, 0.0))
        if outward.length < 1e-4:
            outward = Vector((pt_world.x - nearest_w.x, pt_world.y - nearest_w.y, 0.0))
        if outward.length < 1e-4 and normal is not None:
            world_normal = (mat.to_3x3() @ normal)
            outward = Vector((world_normal.x, world_normal.y, 0.0))
        if outward.length < 1e-4:
            outward = Vector((1.0, 0.0, 0.0))
        outward.normalize()
        # Keep the requested radial station. Snapping to the nearest surface can
        # pull a hanging assembly inward onto the trunk or deck.
        radial = max(Vector((pt_world.x, pt_world.y, 0.0)).length, Vector((nearest_w.x, nearest_w.y, 0.0)).length + 0.04)
        anchor_w = Vector((outward.x * radial, outward.y * radial, pt_world.z))
        surface = bvh.find_nearest(inv_mat @ Vector((nearest_w.x, nearest_w.y, pt_world.z)))
        if surface and surface[0] is not None:
            surface_w = mat @ surface[0]
            anchor_w.z = max(pt_world.z, surface_w.z + 0.01)
        worst_clear = 999.0
        payload_top = anchor_w.z - d_len
        payload_bot = payload_top - payload_height - 0.14
        for z_u in (0.0, 0.25, 0.5, 0.75, 1.0):
            z = payload_top * (1.0 - z_u) + payload_bot * z_u
            for a_i in range(8):
                ang = 2.0 * math.pi * a_i / 8.0
                sample = Vector((
                    anchor_w.x + payload_radius * math.cos(ang),
                    anchor_w.y + payload_radius * math.sin(ang),
                    z,
                ))
                nearest = bvh.find_nearest(inv_mat @ sample)
                dist = nearest[3] if nearest and nearest[3] is not None else 999.0
                if dist < worst_clear:
                    worst_clear = dist
        for z_u in (0.35, 0.65, 0.90):
            z = anchor_w.z - d_len * z_u
            sample = Vector((anchor_w.x, anchor_w.y, z))
            nearest = bvh.find_nearest(inv_mat @ sample)
            dist = nearest[3] if nearest and nearest[3] is not None else 999.0
            if dist - 0.025 < worst_clear:
                worst_clear = dist - 0.025
        return anchor_w, worst_clear

    best_anchor, best_clear = eval_anchor(desired_anchor, drop_length)
    best_drop = drop_length
    if best_clear >= min_clearance_m:
        return best_anchor, best_drop, best_clear
    radial_dir = Vector((desired_anchor.x, desired_anchor.y, 0.0))
    if radial_dir.length < 1e-4:
        radial_dir = Vector((1.0, 0.0, 0.0))
    else:
        radial_dir.normalize()
    tangent_dir = Vector((-radial_dir.y, radial_dir.x, 0.0))
    for dr in (0.08, 0.16, 0.25, 0.35, -0.08):
        for dt in (0.0, 0.12, -0.12, 0.22, -0.22):
            for dd in (0.0, 0.12, -0.10, 0.22):
                cand = desired_anchor + radial_dir * dr + tangent_dir * dt
                d_try = max(0.32, drop_length + dd)
                anc, clr = eval_anchor(cand, d_try)
                if clr > best_clear:
                    best_clear = clr
                    best_anchor = anc
                    best_drop = d_try
                if best_clear >= min_clearance_m:
                    return best_anchor, best_drop, best_clear
    return best_anchor, best_drop, best_clear


def _principled_input(bsdf, names, value):
    for name in names:
        if name in bsdf.inputs:
            bsdf.inputs[name].default_value = value
            return True
    return False


def make_surface_material(name, style="organic_fissured", base_color=(0.62, 0.62, 0.64)):
    mat = bpy.data.materials.get(name) or bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    if style == "emissive_core":
        em = nt.nodes.new("ShaderNodeEmission")
        em.inputs["Color"].default_value = (*base_color, 1.0)
        em.inputs["Strength"].default_value = 18.0
        nt.links.new(em.outputs["Emission"], out.inputs["Surface"])
        return mat
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    tex_coord = nt.nodes.new("ShaderNodeTexCoord")
    noise_n = nt.nodes.new("ShaderNodeTexNoise")
    noise_n.inputs["Scale"].default_value = 8.0 if style == "organic_fissured" else 22.0
    noise_n.inputs["Detail"].default_value = 8.0
    nt.links.new(tex_coord.outputs["Object"], noise_n.inputs["Vector"])
    if style == "transmissive_enclosure":
        _principled_input(bsdf, ("Base Color",), (*base_color, 1.0))
        _principled_input(bsdf, ("Roughness",), 0.22)
        _principled_input(bsdf, ("IOR",), 1.45)
        _principled_input(bsdf, ("Transmission Weight", "Transmission"), 0.78)
        _principled_input(bsdf, ("Emission Color", "Emission"), (*base_color, 1.0))
        _principled_input(bsdf, ("Emission Strength",), 0.6)
        return mat
    ramp = nt.nodes.new("ShaderNodeValToRGB")
    dark = tuple(max(0.0, c * 0.35) for c in base_color)
    light = tuple(min(1.0, c * 1.45) for c in base_color)
    ramp.color_ramp.elements[0].color = (*dark, 1.0)
    ramp.color_ramp.elements[1].color = (*light, 1.0)
    nt.links.new(noise_n.outputs["Fac"], ramp.inputs["Fac"])
    nt.links.new(ramp.outputs["Color"], bsdf.inputs["Base Color"])
    if style == "weathered_metal":
        _principled_input(bsdf, ("Metallic",), 0.88)
        _principled_input(bsdf, ("Roughness",), 0.42)
    else:
        _principled_input(bsdf, ("Metallic",), 0.04)
        _principled_input(bsdf, ("Roughness",), 0.78)
    bump = nt.nodes.new("ShaderNodeBump")
    bump.inputs["Strength"].default_value = 0.45 if style == "organic_fissured" else 0.18
    nt.links.new(noise_n.outputs["Fac"], bump.inputs["Height"])
    nt.links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])
    return mat


def assign_material(obj, material):
    if obj.data.materials:
        obj.data.materials[0] = material
    else:
        obj.data.materials.append(material)


SHADER_GRAPH_NODES = {
    "coordinates": ("ShaderNodeTexCoord", ()),
    "geometry": ("ShaderNodeNewGeometry", ()),
    "attribute": ("ShaderNodeAttribute", ("attribute_name",)),
    "mapping": ("ShaderNodeMapping", ("vector_type",)),
    "noise": ("ShaderNodeTexNoise", ("noise_dimensions",)),
    "voronoi": ("ShaderNodeTexVoronoi", ("feature", "distance", "voronoi_dimensions")),
    "wave": ("ShaderNodeTexWave", ("wave_type", "bands_direction", "rings_direction", "wave_profile")),
    "gradient": ("ShaderNodeTexGradient", ("gradient_type",)),
    "checker": ("ShaderNodeTexChecker", ()),
    "brick": ("ShaderNodeTexBrick", ("offset", "offset_frequency", "squash", "squash_frequency")),
    "math": ("ShaderNodeMath", ("operation", "use_clamp")),
    "vector_math": ("ShaderNodeVectorMath", ("operation",)),
    "mix": ("ShaderNodeMix", ("data_type", "blend_type", "clamp_factor", "clamp_result")),
    "ramp": ("ShaderNodeValToRGB", ()),
    "map_range": ("ShaderNodeMapRange", ("data_type", "interpolation_type", "clamp")),
    "clamp": ("ShaderNodeClamp", ("clamp_type",)),
    "bump": ("ShaderNodeBump", ("invert",)),
    "separate_xyz": ("ShaderNodeSeparateXYZ", ()),
    "combine_xyz": ("ShaderNodeCombineXYZ", ()),
    "separate_color": ("ShaderNodeSeparateColor", ("mode",)),
    "combine_color": ("ShaderNodeCombineColor", ("mode",)),
    "hue_saturation": ("ShaderNodeHueSaturation", ()),
    "invert": ("ShaderNodeInvert", ()),
    "occlusion": ("ShaderNodeAmbientOcclusion", ("samples", "inside", "only_local")),
}

SHADER_SURFACE_SOCKETS = {
    "baseColor": ("Base Color",), "roughness": ("Roughness",), "metallic": ("Metallic",), "normal": ("Normal",),
    "alpha": ("Alpha",), "emission": ("Emission Color", "Emission"), "emissionStrength": ("Emission Strength",),
    "specular": ("Specular IOR Level", "Specular"), "ior": ("IOR",), "transmission": ("Transmission Weight", "Transmission"),
    "coat": ("Coat Weight", "Clearcoat"), "coatRoughness": ("Coat Roughness", "Clearcoat Roughness"),
    "subsurface": ("Subsurface Weight", "Subsurface"),
}


def _graph_error(detail):
    raise ValueError("BLENDER_SHADER_GRAPH_INVALID: " + str(detail)[:120])


def _socket(sockets, key):
    key = str(key)
    name, _, index = key.partition("#")
    matches = [s for s in sockets if s.name == name and s.enabled] or [s for s in sockets if s.identifier == name]
    position = int(index) if index.isdigit() else 0
    if position >= len(matches):
        _graph_error("unknown socket " + key)
    return matches[position]


def _set_socket(socket, value):
    current = socket.default_value
    if isinstance(current, (int, float)) and not isinstance(current, bool):
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
            _graph_error("number expected for " + socket.name)
        socket.default_value = value
        return
    if isinstance(current, bool):
        socket.default_value = bool(value)
        return
    size = len(current)
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        value = [value] * size
    if not isinstance(value, (list, tuple)) or any(not isinstance(v, (int, float)) or not math.isfinite(v) for v in value):
        _graph_error("vector expected for " + socket.name)
    value = list(value)
    if size == 4 and len(value) == 3:
        value.append(1.0)
    if len(value) != size:
        _graph_error("wrong length for " + socket.name)
    socket.default_value = value


def build_shader_graph(name, graph):
    """Build a Principled material from a caller-authored node graph."""
    if not isinstance(graph, dict):
        _graph_error("graph object expected")
    specs = graph.get("nodes", [])
    surface = graph.get("surface", {})
    if not isinstance(specs, list) or len(specs) > 48 or not isinstance(surface, dict):
        _graph_error("at most 48 nodes and a surface object")
    material = bpy.data.materials.get(name) or bpy.data.materials.new(name=name)
    material.use_nodes = True
    tree = material.node_tree
    tree.nodes.clear()
    output = tree.nodes.new("ShaderNodeOutputMaterial")
    bsdf = tree.nodes.new("ShaderNodeBsdfPrincipled")
    tree.links.new(bsdf.outputs["BSDF"], output.inputs["Surface"])
    nodes = {}
    for spec in specs:
        if not isinstance(spec, dict) or spec.get("type") not in SHADER_GRAPH_NODES:
            _graph_error("unknown node type " + str(spec.get("type") if isinstance(spec, dict) else spec))
        key = spec.get("id")
        if not isinstance(key, str) or not key or "." in key or key in nodes or len(key) > 40:
            _graph_error("invalid node id")
        bl_type, allowed = SHADER_GRAPH_NODES[spec["type"]]
        node = tree.nodes.new(bl_type)
        node.name = key
        props = spec.get("props") or {}
        if not isinstance(props, dict):
            _graph_error("props object expected")
        for prop, value in props.items():
            if prop not in allowed or not hasattr(node, prop):
                _graph_error("unsupported property " + str(prop))
            try:
                setattr(node, prop, value)
            except (TypeError, ValueError):
                _graph_error("invalid value for " + prop)
        if spec["type"] == "ramp" and spec.get("stops") is not None:
            stops = spec["stops"]
            if not isinstance(stops, list) or not 2 <= len(stops) <= 8:
                _graph_error("2-8 ramp stops")
            ramp = node.color_ramp
            while len(ramp.elements) > 1:
                ramp.elements.remove(ramp.elements[-1])
            for index, stop in enumerate(sorted(stops, key=lambda item: item[0] if isinstance(item, list) and item else 0)):
                if not isinstance(stop, list) or len(stop) != 2 or not isinstance(stop[1], list) or len(stop[1]) not in (3, 4):
                    _graph_error("ramp stop is [position, [r,g,b]]")
                element = ramp.elements[0] if index == 0 else ramp.elements.new(float(stop[0]))
                element.position = float(stop[0])
                element.color = (*[float(c) for c in stop[1][:3]], float(stop[1][3]) if len(stop[1]) == 4 else 1.0)
            if spec.get("interpolation") in ("LINEAR", "EASE", "CONSTANT", "B_SPLINE", "CARDINAL"):
                ramp.interpolation = spec["interpolation"]
        nodes[key] = node

    def connect(target, value):
        if isinstance(value, str) and value.startswith("@"):
            source, _, socket = value[1:].partition(".")
            if source not in nodes:
                _graph_error("unknown node " + source)
            origin = _socket(nodes[source].outputs, socket) if socket else next(s for s in nodes[source].outputs if s.enabled)
            tree.links.new(origin, target)
        else:
            _set_socket(target, value)

    for spec in specs:
        inputs = spec.get("inputs") or {}
        if not isinstance(inputs, dict):
            _graph_error("inputs object expected")
        for socket, value in inputs.items():
            connect(_socket(nodes[spec["id"]].inputs, socket), value)
    for channel, value in surface.items():
        names = SHADER_SURFACE_SOCKETS.get(channel)
        socket = next((bsdf.inputs[n] for n in names or () if n in bsdf.inputs), None)
        if socket is None:
            _graph_error("unknown surface channel " + str(channel))
        connect(socket, value)
    material.diffuse_color = bsdf.inputs["Base Color"].default_value
    return material


def write_attribute(obj, name, values):
    """Store one float or 3-vector per vertex for an attribute shader node."""
    mesh = obj.data
    if np is None:
        raise ValueError("BLENDER_NUMPY_REQUIRED")
    data = np.asarray(values, dtype=float)
    if data.shape == (len(mesh.vertices),):
        kind, field = "FLOAT", "value"
    elif data.shape == (len(mesh.vertices), 3):
        kind, field = "FLOAT_VECTOR", "vector"
    else:
        raise ValueError("BLENDER_ATTRIBUTE_INVALID")
    if not np.isfinite(data).all():
        raise ValueError("BLENDER_ATTRIBUTE_INVALID")
    existing = mesh.attributes.get(name)
    if existing is not None:
        mesh.attributes.remove(existing)
    attribute = mesh.attributes.new(name, kind, "POINT")
    attribute.data.foreach_set(field, data.ravel())
    mesh.update()
    return attribute.name


def assign_material_region(obj, material, center, radius):
    """Give faces whose center lies inside a world region their own material slot."""
    if np is None:
        raise ValueError("BLENDER_NUMPY_REQUIRED")
    bpy.context.view_layer.update()
    mesh = obj.data
    centers = np.empty(len(mesh.polygons) * 3)
    mesh.polygons.foreach_get("center", centers)
    matrix = np.array(obj.matrix_world, dtype=float)
    world = centers.reshape(-1, 3) @ matrix[:3, :3].T + matrix[:3, 3]
    inside = region_weights(world, center, radius) > 0
    if not mesh.materials:
        mesh.materials.append(bpy.data.materials.new(obj.name + "Base"))
    names = [m.name if m else None for m in mesh.materials]
    if material.name in names:
        slot = names.index(material.name)
    else:
        mesh.materials.append(material)
        slot = len(mesh.materials) - 1
    indices = np.empty(len(mesh.polygons), dtype=np.int32)
    mesh.polygons.foreach_get("material_index", indices)
    indices[inside] = slot
    mesh.polygons.foreach_set("material_index", indices)
    mesh.update()
    return int(inside.sum())


def unwrap_uv(obj, method="smart", angle=66.0, margin=0.02):
    _select_only(obj)
    bpy.ops.object.mode_set(mode="EDIT")
    try:
        bpy.ops.mesh.select_all(action="SELECT")
        if method == "smart":
            bpy.ops.uv.smart_project(angle_limit=math.radians(angle), island_margin=margin)
        elif method == "cube":
            bpy.ops.uv.cube_project(scale_to_bounds=True)
        elif method == "sphere":
            bpy.ops.uv.sphere_project(scale_to_bounds=True)
        elif method == "cylinder":
            bpy.ops.uv.cylinder_project(scale_to_bounds=True)
        elif method == "unwrap":
            bpy.ops.uv.unwrap(method="ANGLE_BASED", margin=margin)
        else:
            raise ValueError("BLENDER_UV_METHOD_INVALID")
    finally:
        bpy.ops.object.mode_set(mode="OBJECT")
    return [layer.name for layer in obj.data.uv_layers]


def _bake_channel(tree, bsdf, output, socket, image, kind="EMIT"):
    target = tree.nodes.new("ShaderNodeTexImage")
    target.image = image
    tree.nodes.active = target
    emission = None
    try:
        if kind == "EMIT":
            emission = tree.nodes.new("ShaderNodeEmission")
            if socket.is_linked:
                tree.links.new(socket.links[0].from_socket, emission.inputs["Color"])
            else:
                value = socket.default_value
                emission.inputs["Color"].default_value = tuple(value) if hasattr(value, "__len__") else (value, value, value, 1.0)
            tree.links.new(emission.outputs["Emission"], output.inputs["Surface"])
        bpy.ops.object.bake(type=kind, margin=4, use_clear=True)
    finally:
        tree.links.new(bsdf.outputs["BSDF"], output.inputs["Surface"])
        if emission is not None:
            tree.nodes.remove(emission)
        tree.nodes.remove(target)


def _bake_image(name, size, data=False):
    old = bpy.data.images.get(name)
    if old is not None:
        bpy.data.images.remove(old)
    image = bpy.data.images.new(name, width=size, height=size, alpha=False)
    if data:
        image.colorspace_settings.name = "Non-Color"
    return image


def bake_pbr_for_export(obj, size=256):
    """Bake linked base color, roughness, metallic, normal and emission into exportable textures."""
    if obj.type != "MESH" or not obj.data.materials:
        return {"baked": False, "reason": "MATERIAL_MISSING"}
    material = obj.data.materials[0]
    if not material or not material.use_nodes:
        return {"baked": False, "reason": "NODES_MISSING"}
    tree = material.node_tree
    bsdf = next((n for n in tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
    output = next((n for n in tree.nodes if n.type == "OUTPUT_MATERIAL"), None)
    if bsdf is None or output is None:
        return {"baked": False, "reason": "PRINCIPLED_MISSING"}
    if len(obj.data.materials) > 1:
        return {"baked": False, "reason": "MULTIPLE_MATERIALS_UNSUPPORTED"}
    scene = bpy.context.scene
    previous = (scene.render.engine, scene.cycles.samples, scene.cycles.use_denoising)
    prefix = obj.name[:48]
    channels = []
    try:
        scene.render.engine = "CYCLES"
        scene.cycles.device = "CPU"
        scene.cycles.samples = 4
        # Denoising yields black bakes on builds without a denoiser.
        scene.cycles.use_denoising = False
        _select_only(obj)
        if not obj.data.uv_layers:
            unwrap_uv(obj)
        baked = {}
        base = bsdf.inputs["Base Color"]
        if base.is_linked:
            baked["baseColor"] = _bake_image(prefix + "_Bake", size)
            _bake_channel(tree, bsdf, output, base, baked["baseColor"])
        rough, metal = bsdf.inputs["Roughness"], bsdf.inputs["Metallic"]
        if rough.is_linked or metal.is_linked:
            parts = []
            for socket in (rough, metal):
                image = _bake_image(prefix + "_Tmp" + socket.name, size, data=True)
                _bake_channel(tree, bsdf, output, socket, image)
                pixels = np.empty(size * size * 4, dtype=np.float32)
                image.pixels.foreach_get(pixels)
                parts.append(pixels.reshape(-1, 4)[:, 0])
                bpy.data.images.remove(image)
            packed = np.ones((size * size, 4), dtype=np.float32)
            packed[:, 1], packed[:, 2] = parts
            image = _bake_image(prefix + "_MetalRough", size, data=True)
            image.pixels.foreach_set(packed.ravel())
            baked["metalRough"] = image
        normal = bsdf.inputs["Normal"]
        if normal.is_linked:
            baked["normal"] = _bake_image(prefix + "_Normal", size, data=True)
            _bake_channel(tree, bsdf, output, normal, baked["normal"], kind="NORMAL")
        emission = next((bsdf.inputs[n] for n in ("Emission Color", "Emission") if n in bsdf.inputs), None)
        if emission is not None and emission.is_linked:
            baked["emission"] = _bake_image(prefix + "_Emission", size)
            _bake_channel(tree, bsdf, output, emission, baked["emission"])
        if not baked:
            return {"baked": False, "reason": "NO_LINKED_CHANNELS"}
        for channel, image in baked.items():
            image.pack()
            node = tree.nodes.new("ShaderNodeTexImage")
            node.name = "NyaBake_" + channel
            node.image = image
            if channel == "baseColor":
                tree.links.new(node.outputs["Color"], base)
            elif channel == "metalRough":
                split = tree.nodes.new("ShaderNodeSeparateColor")
                tree.links.new(node.outputs["Color"], split.inputs["Color"])
                tree.links.new(split.outputs["Green"], rough)
                tree.links.new(split.outputs["Blue"], metal)
            elif channel == "normal":
                mapper = tree.nodes.new("ShaderNodeNormalMap")
                tree.links.new(node.outputs["Color"], mapper.inputs["Color"])
                tree.links.new(mapper.outputs["Normal"], normal)
            else:
                tree.links.new(node.outputs["Color"], emission)
            channels.append(channel)
        first = next(iter(baked.values()))
        return {"baked": True, "image": first.name, "size": size, "channels": channels}
    except Exception as error:
        return {"baked": False, "reason": str(error)[:120]}
    finally:
        scene.render.engine, scene.cycles.samples, scene.cycles.use_denoising = previous


def measure_component_grounding(obj, ground_z=0.0, contact=0.02):
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.verts.ensure_lookup_table()
    visited = set()
    reports = []
    matrix = obj.matrix_world
    for vertex in bm.verts:
        if vertex.index in visited:
            continue
        stack = [vertex]
        visited.add(vertex.index)
        min_z = (matrix @ vertex.co).z
        count = 0
        while stack:
            current = stack.pop()
            count += 1
            z_value = (matrix @ current.co).z
            if z_value < min_z:
                min_z = z_value
            for edge in current.link_edges:
                other = edge.other_vert(current)
                if other.index not in visited:
                    visited.add(other.index)
                    stack.append(other)
        grounded = abs(min_z - ground_z) <= contact
        reports.append({
            "vertices": count,
            "min_z_m": round(float(min_z), 4),
            "ground_gap_m": round(float(min_z - ground_z), 4),
            "grounded": grounded,
            "floating": not grounded,
        })
    bm.free()
    return reports


def count_connected_components(obj):
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.verts.ensure_lookup_table()
    visited = set()
    components = 0
    for v in bm.verts:
        if v.index in visited:
            continue
        components += 1
        stack = [v]
        visited.add(v.index)
        while stack:
            curr = stack.pop()
            for e in curr.link_edges:
                other = e.other_vert(curr)
                if other.index not in visited:
                    visited.add(other.index)
                    stack.append(other)
    bm.free()
    return components


def mesh_min_distance_to_bvh(obj, target_bvh, target_inv_mat, z_filter_max=None):
    depsgraph = bpy.context.evaluated_depsgraph_get()
    eval_obj = obj.evaluated_get(depsgraph)
    mesh = eval_obj.to_mesh()
    mat = eval_obj.matrix_world
    min_dist = 999.0
    try:
        for v in mesh.vertices:
            w = mat @ v.co
            if z_filter_max is not None and w.z > z_filter_max:
                continue
            hit = target_bvh.find_nearest(target_inv_mat @ w)
            if hit and hit[0] is not None:
                loc, norm, _index, dist = hit
                to_pt = (target_inv_mat @ w) - loc
                signed = dist if to_pt.dot(norm) >= 0.0 else -dist
                if signed < min_dist:
                    min_dist = signed
    finally:
        eval_obj.to_mesh_clear()
    return float(min_dist)


def verify_structure(body_obj, support_targets, suspended_assemblies, ground_z=0.0):
    depsgraph = bpy.context.evaluated_depsgraph_get()
    body_bvh = BVHTree.FromObject(body_obj, depsgraph)
    body_inv = body_obj.matrix_world.inverted()
    body_mat = body_obj.matrix_world
    eval_body = body_obj.evaluated_get(depsgraph)
    body_mesh = eval_body.to_mesh()
    world_verts = [body_mat @ v.co for v in body_mesh.vertices]
    xs = [p.x for p in world_verts] or [0.0]
    ys = [p.y for p in world_verts] or [0.0]
    zs = [p.z for p in world_verts] or [0.0]
    bbox_min = [min(xs), min(ys), min(zs)]
    bbox_max = [max(xs), max(ys), max(zs)]
    size = [bbox_max[i] - bbox_min[i] for i in range(3)]
    uv_layers = len(body_mesh.uv_layers)
    uv_covered = 0.0
    if uv_layers > 0:
        uv_data = body_mesh.uv_layers.active.data
        non_zero = sum(1 for d in uv_data if d.uv.length > 1e-6)
        uv_covered = non_zero / max(1, len(uv_data))
    support_reports = []
    for t in support_targets:
        tx, ty = t["x"], t["y"]
        search_r = max(0.38, t.get("radius", 0.14) * 3.2)
        near_verts = [
            p for p in world_verts
            if math.hypot(p.x - tx, p.y - ty) <= search_r and p.z <= ground_z + 0.35
        ]
        if near_verts:
            min_z = min(p.z for p in near_verts)
            contact_pts = [p for p in near_verts if p.z <= ground_z + 0.03]
            if len(contact_pts) >= 3:
                cxs = [p.x for p in contact_pts]
                cys = [p.y for p in contact_pts]
                footprint_area = (max(cxs) - min(cxs)) * (max(cys) - min(cys)) * 0.78
            else:
                footprint_area = 0.0
            support_reports.append({
                "name": t.get("name"),
                "min_z_m": round(float(min_z), 4),
                "ground_gap_m": round(float(abs(min_z - ground_z)), 4),
                "contact_verts": len(contact_pts),
                "footprint_area_m2": round(float(footprint_area), 4),
                "grounded": abs(min_z - ground_z) <= 0.02 and len(contact_pts) >= 3,
                "footprintIsNotGroundingProof": True,
            })
        else:
            support_reports.append({
                "name": t.get("name"),
                "min_z_m": None,
                "ground_gap_m": None,
                "contact_verts": 0,
                "footprint_area_m2": 0.0,
                "grounded": False,
            })
    eval_body.to_mesh_clear()
    components = count_connected_components(body_obj)
    suspension_reports = []
    for asm in suspended_assemblies:
        anchor_pt = Vector(asm["anchor"])
        chain_obj = asm.get("chain_obj")
        payload_objs = asm.get("payload_objs") or {}
        hit = body_bvh.find_nearest(body_inv @ anchor_pt)
        anchor_dist = hit[3] if hit and hit[3] is not None else 999.0
        payload_clearances = []
        for part_key in ("frame", "glass"):
            if part_key in payload_objs and payload_objs[part_key] is not None:
                payload_clearances.append(mesh_min_distance_to_bvh(payload_objs[part_key], body_bvh, body_inv))
        payload_clearance = min(payload_clearances) if payload_clearances else 999.0
        lower_chain_clearance = 999.0
        if chain_obj is not None:
            lower_chain_clearance = mesh_min_distance_to_bvh(
                chain_obj, body_bvh, body_inv, z_filter_max=anchor_pt.z - 0.16
            )
        suspension_reports.append({
            "name": asm.get("name"),
            "link_count": asm.get("link_count"),
            "anchor_gap_m": round(float(anchor_dist), 4),
            "payload_clearance_m": round(float(payload_clearance), 4),
            "lower_chain_clearance_m": round(float(lower_chain_clearance), 4),
            "anchor_attached": anchor_dist <= 0.12,
            "zero_intersection": payload_clearance >= 0.002 and lower_chain_clearance >= 0.002,
            "clearanceIsNotAttachment": True,
        })
    component_grounding = measure_component_grounding(body_obj, ground_z=ground_z, contact=0.02)
    floating_components = [item for item in component_grounding if item["floating"]]
    all_grounded = (
        (all(s["grounded"] for s in support_reports) if support_reports else True)
        and not floating_components
    )
    all_clear = all(s["zero_intersection"] and s["anchor_attached"] for s in suspension_reports) if suspension_reports else True
    return {
        "body": {
            "name": body_obj.name,
            "bbox_min_m": [round(v, 3) for v in bbox_min],
            "bbox_max_m": [round(v, 3) for v in bbox_max],
            "dimensions_m": [round(v, 3) for v in size],
            "height_m": round(size[2], 3),
            "vertices": len(world_verts),
            "connected_components": components,
            "single_manifold": components == 1,
            "floating_components": len(floating_components),
            "component_grounding": component_grounding,
            "uv_layers": uv_layers,
            "uv_coverage_ratio": round(uv_covered, 4),
        },
        "support_limbs": support_reports,
        "suspended_assemblies": suspension_reports,
        "summary_pass": {
            "single_body_manifold": components == 1,
            "all_supports_grounded": all_grounded,
            "no_floating_components": not floating_components,
            "all_suspensions_attached_and_clear": all_clear,
            "uv_present": uv_layers > 0 and uv_covered > 0.9,
        },
        "clampIsNotGroundingProof": True,
    }


def sdf_sphere(point, center, radius):
    return math.sqrt(sum((point[i] - center[i]) ** 2 for i in range(3))) - radius


def sdf_box(point, center, half_extents):
    qx = abs(point[0] - center[0]) - half_extents[0]
    qy = abs(point[1] - center[1]) - half_extents[1]
    qz = abs(point[2] - center[2]) - half_extents[2]
    outside = math.sqrt(max(qx, 0.0) ** 2 + max(qy, 0.0) ** 2 + max(qz, 0.0) ** 2)
    inside = min(max(qx, max(qy, qz)), 0.0)
    return outside + inside


def sdf_capsule(point, start, end, radius):
    ax, ay, az = start
    bx, by, bz = end
    px, py, pz = point[0] - ax, point[1] - ay, point[2] - az
    dx, dy, dz = bx - ax, by - ay, bz - az
    denom = dx * dx + dy * dy + dz * dz
    t = 0.0 if denom <= 1e-12 else max(0.0, min(1.0, (px * dx + py * dy + pz * dz) / denom))
    return math.sqrt((px - dx * t) ** 2 + (py - dy * t) ** 2 + (pz - dz * t) ** 2) - radius


def sdf_smooth_union(left, right, k):
    if k <= 1e-6:
        return min(left, right)
    h = max(k - abs(left - right), 0.0) / k
    return min(left, right) - h * h * k * 0.25


def sdf_cylinder(point, start, end, radius):
    a, b, p = Vector(start), Vector(end), Vector(point)
    axis = b - a
    length = axis.length
    if length <= 1e-9:
        raise ValueError("BLENDER_SDF_INVALID")
    direction = axis / length
    rel = p - (a + b) * 0.5
    along = rel.dot(direction)
    radial = (rel - direction * along).length - radius
    axial = abs(along) - length * 0.5
    return min(max(radial, axial), 0.0) + math.hypot(max(radial, 0.0), max(axial, 0.0))


def sdf_torus(point, center, major_radius, minor_radius):
    x, y, z = (point[i] - center[i] for i in range(3))
    return math.hypot(math.hypot(x, y) - major_radius, z) - minor_radius


def sdf_ellipsoid(point, center, radii):
    q = [(point[i] - center[i]) / radii[i] for i in range(3)]
    k0 = math.sqrt(sum(v * v for v in q))
    k1 = math.sqrt(sum((q[i] / radii[i]) ** 2 for i in range(3)))
    if k1 <= 1e-12:
        return -min(radii)
    return k0 * (k0 - 1.0) / k1


def sdf_polyline(point, points, radii):
    best = None
    for index in range(len(points) - 1):
        a, b = Vector(points[index]), Vector(points[index + 1])
        segment = b - a
        denom = segment.length_squared
        rel = Vector(point) - a
        t = 0.0 if denom <= 1e-12 else max(0.0, min(1.0, rel.dot(segment) / denom))
        radius = radii[index] + (radii[index + 1] - radii[index]) * t
        value = (rel - segment * t).length - radius
        best = value if best is None else min(best, value)
    return best


def _sweep_series(values, count, default):
    if not isinstance(values, (list, tuple)) or not values:
        return [float(default)] * count
    series = [float(item) for item in values]
    if len(series) == 1:
        return series * count
    if len(series) != count:
        raise ValueError("BLENDER_SDF_INVALID")
    return series


_SWEEP_SAMPLE_CACHE = {}


def sweep_sample_count(spec, samples=None):
    ribs = int(spec.get("ribs") or 0)
    if samples is None:
        samples = max(16, ribs * 8) if ribs > 0 else 16
    elif ribs > 0:
        samples = max(int(samples), ribs * 8)
    return max(8, min(64, int(samples)))


def sample_sweep_curve(spec, samples=None):
    samples = sweep_sample_count(spec, samples)
    cache_key = (
        samples,
        json.dumps({
            "points": spec.get("points"),
            "radii": spec.get("radii"),
            "eccentricities": spec.get("eccentricities"),
            "profiles": spec.get("profiles"),
            "twists": spec.get("twists"),
            "ribs": spec.get("ribs"),
            "ribAmp": spec.get("ribAmp")
        }, sort_keys=True, default=lambda value: list(value) if isinstance(value, tuple) else value)
    )
    cached = _SWEEP_SAMPLE_CACHE.get(cache_key)
    if cached is not None:
        return cached
    points = [Vector(item) for item in spec["points"]]
    count = max(8, int(samples))
    positions = [eval_catmull_rom(points, index / (count - 1)) for index in range(count)]
    _, normals, binormals = compute_parallel_transport_frames(positions)
    radii = _sweep_series(spec.get("radii"), len(points), 0.08)
    eccentricities = _sweep_series(spec.get("eccentricities"), len(points), 1.0)
    profiles = _sweep_series(spec.get("profiles"), len(points), 2.0)
    twists = _sweep_series(spec.get("twists"), len(points), 0.0)
    ribs = int(spec.get("ribs") or 0)
    rib_amp = float(spec.get("ribAmp") or 0.0)
    sampled = []
    for index, position in enumerate(positions):
        t = index / (count - 1)
        radius = max(0.004, eval_scalar_spline(radii, t))
        if ribs > 0 and rib_amp > 0:
            radius *= 1.0 + rib_amp * math.sin(ribs * 2.0 * math.pi * t)
        sampled.append({
            "position": position,
            "normal": normals[index],
            "binormal": binormals[index],
            "radius": max(0.004, radius),
            "eccentricity": max(0.35, eval_scalar_spline(eccentricities, t)),
            "profile": max(1.4, eval_scalar_spline(profiles, t)),
            "twist": eval_scalar_spline(twists, t),
        })
    _SWEEP_SAMPLE_CACHE[cache_key] = sampled
    return sampled


def _sweep_frame(sample):
    twist = sample["twist"]
    cosine, sine = math.cos(twist), math.sin(twist)
    normal = sample["normal"] * cosine + sample["binormal"] * sine
    binormal = sample["binormal"] * cosine - sample["normal"] * sine
    tangent = normal.cross(binormal)
    if tangent.length < 1e-8:
        tangent = Vector((0.0, 0.0, 1.0))
    else:
        tangent.normalize()
    return tangent, normal, binormal


def _sweep_radial(rel, sample):
    tangent, normal, binormal = _sweep_frame(sample)
    rel = rel - tangent * rel.dot(tangent)
    radius = sample["radius"]
    eccentricity = sample["eccentricity"]
    profile = sample["profile"]
    x = rel.dot(normal) / max(radius * eccentricity, 1e-6)
    y = rel.dot(binormal) / max(radius, 1e-6)
    radial = (abs(x) ** profile + abs(y) ** profile) ** (1.0 / profile)
    scale = radius * min(1.0, eccentricity)
    return (radial - 1.0) * scale


def _lerp_sweep_sample(left, right, t):
    return {
        "position": left["position"].lerp(right["position"], t),
        "normal": left["normal"].lerp(right["normal"], t).normalized(),
        "binormal": left["binormal"].lerp(right["binormal"], t).normalized(),
        "radius": left["radius"] + (right["radius"] - left["radius"]) * t,
        "eccentricity": left["eccentricity"] + (right["eccentricity"] - left["eccentricity"]) * t,
        "profile": left["profile"] + (right["profile"] - left["profile"]) * t,
        "twist": left["twist"] + (right["twist"] - left["twist"]) * t,
    }


def _sweep_segment_radial(probe, sampled, index):
    start = sampled[index]["position"]
    end = sampled[index + 1]["position"]
    segment = end - start
    denom = segment.length_squared
    rel = probe - start
    raw = 0.0 if denom <= 1e-12 else rel.dot(segment) / denom
    t = max(0.0, min(1.0, raw))
    sample = _lerp_sweep_sample(sampled[index], sampled[index + 1], t)
    section = _sweep_radial(probe - sample["position"], sample)
    if raw < -1e-6:
        return _sweep_endpoint_distance(probe, sampled[index])
    if raw > 1.0 + 1e-6:
        return _sweep_endpoint_distance(probe, sampled[index + 1])
    edge = min(max(raw, 0.0), 1.0 - min(raw, 1.0)) * segment.length
    if edge < 0.016:
        end_sample = sampled[index] if raw < 0.5 else sampled[index + 1]
        fade = max(0.0, min(1.0, edge / 0.016))
        return fade * section + (1.0 - fade) * _sweep_endpoint_distance(probe, end_sample)
    return section


def _sweep_endpoint_distance(probe, sample):
    tangent, normal, binormal = _sweep_frame(sample)
    rel = probe - sample["position"]
    radius = sample["radius"]
    eccentricity = sample["eccentricity"]
    x = rel.dot(normal) / max(radius * eccentricity, 1e-6)
    y = rel.dot(binormal) / max(radius, 1e-6)
    z = rel.dot(tangent) / max(radius, 1e-6)
    scale = radius * min(1.0, eccentricity)
    profile = sample["profile"]
    metric = (abs(x) ** profile + abs(y) ** profile + abs(z) ** profile) ** (1.0 / profile)
    return (metric - 1.0) * scale


def _sweep_segment_section(probe, sampled, index):
    start = sampled[index]["position"]
    end = sampled[index + 1]["position"]
    segment = end - start
    denom = segment.length_squared
    raw = 0.0 if denom <= 1e-12 else (probe - start).dot(segment) / denom
    t = max(0.0, min(1.0, raw))
    closest = start + segment * t
    sample = _lerp_sweep_sample(sampled[index], sampled[index + 1], t)
    return (probe - closest).length_squared, _sweep_radial(probe - sample["position"], sample)


def sdf_sweep_raw(point, spec):
    sampled = sample_sweep_curve(spec)
    probe = Vector(point)
    distances = sorted(_sweep_segment_radial(probe, sampled, index) for index in range(len(sampled) - 1))
    radial = distances[0]
    for distance in distances[1:4]:
        radial = sdf_smooth_union(radial, distance, 0.012)
    return radial


def _sweep_gradient_norm(point, spec, eps=0.001):
    probe = [float(point[0]), float(point[1]), float(point[2])]
    total = 0.0
    for axis in range(3):
        left = probe[:]
        right = probe[:]
        left[axis] -= eps
        right[axis] += eps
        delta = (sdf_sweep_raw(right, spec) - sdf_sweep_raw(left, spec)) / (2.0 * eps)
        total += delta * delta
    return math.sqrt(total)


_SWEEP_DISTANCE_BOUNDS = {}


def sweep_distance_bound(spec):
    key = json.dumps({
        "points": spec.get("points"),
        "radii": spec.get("radii"),
        "eccentricities": spec.get("eccentricities"),
        "profiles": spec.get("profiles"),
        "twists": spec.get("twists"),
        "ribs": spec.get("ribs"),
        "ribAmp": spec.get("ribAmp")
    }, sort_keys=True, default=lambda value: list(value) if isinstance(value, tuple) else value)
    cached = _SWEEP_DISTANCE_BOUNDS.get(key)
    if cached is not None:
        return cached
    sampled = sample_sweep_curve(spec, samples=max(24, sweep_sample_count(spec)))
    probes = []
    for sample in sampled:
        _, normal, binormal = _sweep_frame(sample)
        reach = sample["radius"] * max(1.0, sample["eccentricity"])
        for scale in (0.7, 1.0, 1.15):
            for step in range(8):
                angle = step * math.pi / 4.0
                direction = normal * math.cos(angle) + binormal * math.sin(angle)
                probes.append(sample["position"] + direction * (reach * scale))
    worst = 1.0
    for probe in probes:
        worst = max(worst, _sweep_gradient_norm(probe, spec))
    bound = max(1.0, worst * 1.05)
    _SWEEP_DISTANCE_BOUNDS[key] = bound
    return bound


def sdf_sweep(point, spec):
    return sdf_sweep_raw(point, spec)


def _sdf_primitive(point, spec):
    kind = spec.get("kind")
    if kind == "cylinder":
        return sdf_cylinder(point, spec["start"], spec["end"], float(spec["radius"]))
    if kind == "torus":
        return sdf_torus(point, spec["center"], float(spec["majorRadius"]), float(spec["minorRadius"]))
    if kind == "ellipsoid":
        return sdf_ellipsoid(point, spec["center"], spec["radii"])
    if kind == "polyline":
        return sdf_polyline(point, spec["points"], spec["radii"])
    if kind == "sweep":
        return sdf_sweep(point, spec)
    if kind == "sphere":
        return sdf_sphere(point, spec["center"], float(spec["radius"]))
    if kind == "box":
        return sdf_box(point, spec["center"], spec["halfExtents"])
    if kind == "capsule":
        return sdf_capsule(point, spec["start"], spec["end"], float(spec["radius"]))
    raise ValueError("BLENDER_SDF_INVALID")


def evaluate_sdf(point, primitives, smooth_k=0.08):
    value = None
    for spec in primitives:
        current = _sdf_primitive(point, spec)
        if value is None:
            value = current
            continue
        k = float(spec.get("smoothK", smooth_k))
        mode = spec.get("mode", "union")
        if mode == "subtract":
            value = -sdf_smooth_union(-value, current, k)
        elif mode == "intersect":
            value = -sdf_smooth_union(-value, -current, k)
        else:
            value = sdf_smooth_union(value, current, k)
    return 1.0 if value is None else value


def _ribbed_scene(primitives):
    return any(spec.get("kind") == "sweep" and int(spec.get("ribs") or 0) > 0 for spec in primitives)


def _sdf_bounds(primitives, pad=0.2, ribbed_scene=False):
    mins = [1e9, 1e9, 1e9]
    maxs = [-1e9, -1e9, -1e9]
    for spec in primitives:
        if spec.get("kind") == "sphere":
            center, radius = spec["center"], float(spec["radius"])
            corners = [(center[i] - radius, center[i] + radius) for i in range(3)]
        elif spec.get("kind") == "box":
            center, half = spec["center"], spec["halfExtents"]
            corners = [(center[i] - half[i], center[i] + half[i]) for i in range(3)]
        elif spec.get("kind") == "capsule":
            radius = float(spec["radius"])
            corners = [(min(spec["start"][i], spec["end"][i]) - radius, max(spec["start"][i], spec["end"][i]) + radius) for i in range(3)]
        elif spec.get("kind") == "cylinder":
            radius = float(spec["radius"])
            corners = [(min(spec["start"][i], spec["end"][i]) - radius, max(spec["start"][i], spec["end"][i]) + radius) for i in range(3)]
        elif spec.get("kind") == "torus":
            center, major, minor = spec["center"], float(spec["majorRadius"]), float(spec["minorRadius"])
            half = (major + minor, major + minor, minor)
            corners = [(center[i] - half[i], center[i] + half[i]) for i in range(3)]
        elif spec.get("kind") == "ellipsoid":
            center, radii = spec["center"], spec["radii"]
            corners = [(center[i] - radii[i], center[i] + radii[i]) for i in range(3)]
        elif spec.get("kind") == "polyline":
            radius = max(spec["radii"])
            corners = [(min(p[i] for p in spec["points"]) - radius, max(p[i] for p in spec["points"]) + radius) for i in range(3)]
        elif spec.get("kind") == "sweep":
            sampled = sample_sweep_curve(spec)
            reach = []
            for sample in sampled:
                # A ribbed assembly needs the sampling domain close to every
                # sweep, otherwise the rib period is lost in unused margin.
                # Unribbed scenes keep the wider bound used by body and plant.
                ribbed = ribbed_scene or int(spec.get("ribs") or 0) > 0
                margin = 1.55 if ribbed else 3.0
                extent = sample["radius"] * max(sample["eccentricity"], 1.0) * margin
                for axis in range(3):
                    for sign in (-1.0, 1.0):
                        offset = Vector((0.0, 0.0, 0.0))
                        offset[axis] = sign * extent
                        reach.append(sample["position"] + offset)
            corners = [(min(point[i] for point in reach), max(point[i] for point in reach)) for i in range(3)]
        else:
            raise ValueError("BLENDER_SDF_INVALID")
        for i in range(3):
            mins[i] = min(mins[i], corners[i][0] - pad)
            maxs[i] = max(maxs[i], corners[i][1] + pad)
    return mins, maxs


FIELD_MESH_MAX_VERTICES = 20000
FIELD_MESH_MAX_FACES = 40000
FIELD_MESH_DEFAULT_BUDGET = 6000
FIELD_MESH_THIN_SAMPLES = 96
FIELD_MESH_MAX_SAMPLES = 1200000


def _sdf_feature_radius(spec):
    kind = spec.get("kind")
    if kind in ("sphere", "capsule"):
        return float(spec["radius"])
    if kind == "cylinder":
        return min(float(spec["radius"]), 0.5 * math.dist(tuple(spec["start"]), tuple(spec["end"])))
    if kind == "box":
        return float(min(spec["halfExtents"]))
    if kind == "torus":
        return float(spec["minorRadius"])
    if kind == "ellipsoid":
        return float(min(spec["radii"]))
    if kind == "polyline":
        return float(min(spec["radii"]))
    if kind == "sweep":
        eccentricity = min(spec.get("eccentricities") or [1.0])
        return float(min(spec["radii"])) * min(1.0, float(eccentricity))
    raise ValueError("BLENDER_SDF_INVALID")


def _norm(values):
    return np.sqrt((values * values).sum(-1))


def _sdf_primitive_batch(points, spec):
    kind = spec.get("kind")
    if kind == "sphere":
        return _norm(points - np.asarray(spec["center"], dtype=float)) - float(spec["radius"])
    if kind == "box":
        q = np.abs(points - np.asarray(spec["center"], dtype=float)) - np.asarray(spec["halfExtents"], dtype=float)
        return _norm(np.maximum(q, 0.0)) + np.minimum(q.max(-1), 0.0)
    if kind == "capsule":
        start = np.asarray(spec["start"], dtype=float)
        delta = np.asarray(spec["end"], dtype=float) - start
        rel = points - start
        denom = float(delta @ delta)
        t = np.zeros(len(points)) if denom <= 1e-12 else np.clip(rel @ delta / denom, 0.0, 1.0)
        return _norm(rel - t[:, None] * delta) - float(spec["radius"])
    if kind == "cylinder":
        start, end = np.asarray(spec["start"], dtype=float), np.asarray(spec["end"], dtype=float)
        axis = end - start
        length = float(np.linalg.norm(axis))
        if length <= 1e-9:
            raise ValueError("BLENDER_SDF_INVALID")
        direction = axis / length
        rel = points - (start + end) * 0.5
        along = rel @ direction
        radial = _norm(rel - along[:, None] * direction) - float(spec["radius"])
        axial = np.abs(along) - length * 0.5
        return np.minimum(np.maximum(radial, axial), 0.0) + np.hypot(np.maximum(radial, 0.0), np.maximum(axial, 0.0))
    if kind == "torus":
        rel = points - np.asarray(spec["center"], dtype=float)
        return np.hypot(np.hypot(rel[:, 0], rel[:, 1]) - float(spec["majorRadius"]), rel[:, 2]) - float(spec["minorRadius"])
    if kind == "ellipsoid":
        radii = np.asarray(spec["radii"], dtype=float)
        q = (points - np.asarray(spec["center"], dtype=float)) / radii
        k0, k1 = _norm(q), _norm(q / radii)
        tiny = k1 <= 1e-12
        return np.where(tiny, -radii.min(), k0 * (k0 - 1.0) / np.where(tiny, 1.0, k1))
    if kind == "polyline":
        path = np.asarray(spec["points"], dtype=float)
        radii = np.asarray(spec["radii"], dtype=float)
        best = np.full(len(points), np.inf)
        for index in range(len(path) - 1):
            start, delta = path[index], path[index + 1] - path[index]
            rel = points - start
            denom = float(delta @ delta)
            t = np.zeros(len(points)) if denom <= 1e-12 else np.clip(rel @ delta / denom, 0.0, 1.0)
            radius = radii[index] + (radii[index + 1] - radii[index]) * t
            best = np.minimum(best, _norm(rel - t[:, None] * delta) - radius)
        return best
    if kind == "sweep":
        return _sdf_sweep_batch_raw(points, spec)
    raise ValueError("BLENDER_SDF_INVALID")


def _sdf_sweep_batch_raw(points, spec):
    sampled = sample_sweep_curve(spec)
    ranked = np.full((len(points), 4), np.inf)
    joints = []
    for sample in sampled:
        frame_t, frame_n, frame_b = _sweep_frame(sample)
        offset = points - np.asarray(tuple(sample["position"]), dtype=float)
        tx = np.asarray(tuple(frame_t), dtype=float)
        nx = np.asarray(tuple(frame_n), dtype=float)
        bx = np.asarray(tuple(frame_b), dtype=float)
        ex = (offset @ nx) / max(sample["radius"] * sample["eccentricity"], 1e-6)
        ey = (offset @ bx) / max(sample["radius"], 1e-6)
        ez = (offset @ tx) / max(sample["radius"], 1e-6)
        scale = sample["radius"] * min(1.0, sample["eccentricity"])
        profile = sample["profile"]
        metric = (np.abs(ex) ** profile + np.abs(ey) ** profile + np.abs(ez) ** profile) ** (1.0 / profile)
        joints.append((metric - 1.0) * scale)
    for index in range(len(sampled) - 1):
        start_pt = np.asarray(tuple(sampled[index]["position"]), dtype=float)
        end_pt = np.asarray(tuple(sampled[index + 1]["position"]), dtype=float)
        segment = end_pt - start_pt
        denom = float(segment @ segment)
        reach = max(sampled[index]["radius"], sampled[index + 1]["radius"]) * max(
            sampled[index]["eccentricity"], sampled[index + 1]["eccentricity"], 1.0
        ) + 0.03
        lower = np.minimum(start_pt, end_pt) - reach
        upper = np.maximum(start_pt, end_pt) + reach
        outside = np.maximum(lower - points, 0.0) + np.maximum(points - upper, 0.0)
        lower_bound = np.linalg.norm(outside, axis=1) - 0.02
        active = ~np.isfinite(ranked[:, 3]) | (lower_bound <= ranked[:, 3] + 0.02)
        finite = np.full(len(points), 1.0e3)
        if np.any(active):
            local = points[active]
            rel = local - start_pt
            raw = np.zeros(len(local)) if denom <= 1e-12 else rel @ segment / denom
            t = np.clip(raw, 0.0, 1.0)
            closest = start_pt + t[:, None] * segment
            twist = sampled[index]["twist"] + (sampled[index + 1]["twist"] - sampled[index]["twist"]) * t
            cosine, sine = np.cos(twist), np.sin(twist)
            n0 = np.asarray(tuple(sampled[index]["normal"]), dtype=float)
            n1 = np.asarray(tuple(sampled[index + 1]["normal"]), dtype=float)
            b0 = np.asarray(tuple(sampled[index]["binormal"]), dtype=float)
            b1 = np.asarray(tuple(sampled[index + 1]["binormal"]), dtype=float)
            normals = n0 + (n1 - n0) * t[:, None]
            binormals = b0 + (b1 - b0) * t[:, None]
            normals = normals / np.maximum(np.linalg.norm(normals, axis=1, keepdims=True), 1e-8)
            binormals = binormals / np.maximum(np.linalg.norm(binormals, axis=1, keepdims=True), 1e-8)
            radii = sampled[index]["radius"] + (sampled[index + 1]["radius"] - sampled[index]["radius"]) * t
            eccentricity = sampled[index]["eccentricity"] + (sampled[index + 1]["eccentricity"] - sampled[index]["eccentricity"]) * t
            profile = sampled[index]["profile"] + (sampled[index + 1]["profile"] - sampled[index]["profile"]) * t
            n_vec = normals * cosine[:, None] + binormals * sine[:, None]
            b_vec = binormals * cosine[:, None] - normals * sine[:, None]
            tangent = np.cross(n_vec, b_vec)
            tangent = tangent / np.maximum(np.linalg.norm(tangent, axis=1, keepdims=True), 1e-8)
            radial_rel = local - closest
            radial_rel = radial_rel - tangent * (radial_rel * tangent).sum(-1)[:, None]
            x = (radial_rel * n_vec).sum(-1) / np.maximum(radii * eccentricity, 1e-6)
            y = (radial_rel * b_vec).sum(-1) / np.maximum(radii, 1e-6)
            metric = (np.abs(x) ** profile + np.abs(y) ** profile) ** (1.0 / profile)
            radial = (metric - 1.0) * radii * np.minimum(1.0, eccentricity)
            length = math.sqrt(max(denom, 0.0))
            edge = np.minimum(np.clip(raw, 0.0, 1.0), 1.0 - np.clip(raw, 0.0, 1.0)) * length
            near_joint = np.where(raw < 0.5, joints[index][active], joints[index + 1][active])
            local_finite = np.where(raw < -1e-6, joints[index][active], radial)
            local_finite = np.where(raw > 1.0 + 1e-6, joints[index + 1][active], local_finite)
            inside_near = (raw >= -1e-6) & (raw <= 1.0 + 1e-6) & (edge < 0.016)
            fade = np.clip(edge / 0.016, 0.0, 1.0)
            local_finite = np.where(inside_near, fade * radial + (1.0 - fade) * near_joint, local_finite)
            finite[active] = local_finite
        ranked = np.sort(np.concatenate([ranked, finite[:, None]], axis=1), axis=1)[:, :4]
    values = ranked[:, 0]
    for column in range(1, 4):
        values = _smooth_min_batch(values, ranked[:, column], 0.012)
    return values


def _smooth_min_batch(left, right, k):
    low = np.minimum(left, right)
    if k <= 1e-6:
        return low
    h = np.maximum(k - np.abs(left - right), 0.0) / k
    return low - h * h * k * 0.25


def _primitive_exterior_bound(points, spec):
    kind = spec.get("kind")
    if kind == "sweep":
        pts = np.asarray(spec["points"], dtype=float)
        reach = max(spec["radii"]) * max(max(spec.get("eccentricities") or [1.0]), 1.0) + 0.03
        lower = pts.min(axis=0) - reach
        upper = pts.max(axis=0) + reach
    elif kind in ("capsule", "cylinder"):
        pts = np.asarray([spec["start"], spec["end"]], dtype=float)
        reach = float(spec["radius"]) + 0.03
        lower = pts.min(axis=0) - reach
        upper = pts.max(axis=0) + reach
    elif kind in ("sphere", "ellipsoid"):
        center = np.asarray(spec.get("center"), dtype=float)
        radii = np.asarray(spec.get("radii") or [spec.get("radius")] * 3, dtype=float)
        lower = center - radii - 0.03
        upper = center + radii + 0.03
    else:
        return np.zeros(len(points))
    outside = np.maximum(lower - points, 0.0) + np.maximum(points - upper, 0.0)
    return np.linalg.norm(outside, axis=1)


_SDF_BATCH_CACHE = {}
_SDF_BATCH_STATS = {"hits": 0, "misses": 0, "bytes": 0}
_SDF_BATCH_CACHE_LIMIT = 256
_SDF_BATCH_CACHE_BYTES = 64 * 1024 * 1024


def sdf_batch_reuse_stats():
    return {
        "hits": int(_SDF_BATCH_STATS["hits"]),
        "misses": int(_SDF_BATCH_STATS["misses"]),
        "entries": len(_SDF_BATCH_CACHE),
        "bytes": int(_SDF_BATCH_STATS["bytes"])
    }


def _sdf_batch_key(points, primitives, smooth_k):
    digest = hashlib.sha256()
    digest.update(np.ascontiguousarray(points, dtype=np.float64).tobytes())
    digest.update(json.dumps(primitives, sort_keys=True, default=lambda value: np.asarray(value).tolist()).encode("utf-8"))
    digest.update(repr(float(smooth_k)).encode("ascii"))
    return digest.hexdigest()


def evaluate_sdf_batch(points, primitives, smooth_k=0.08):
    """Vectorized evaluate_sdf for an (n, 3) array of points."""
    points = np.asarray(points, dtype=float).reshape(-1, 3)
    if np is None or len(points) == 0:
        return _evaluate_sdf_batch_uncached(points, primitives, smooth_k)
    key = _sdf_batch_key(points, primitives, smooth_k)
    cached = _SDF_BATCH_CACHE.get(key)
    if cached is not None:
        _SDF_BATCH_STATS["hits"] += 1
        return cached.copy()
    _SDF_BATCH_STATS["misses"] += 1
    values = _evaluate_sdf_batch_uncached(points, primitives, smooth_k)
    nbytes = int(values.nbytes) + int(points.nbytes)
    if len(_SDF_BATCH_CACHE) < _SDF_BATCH_CACHE_LIMIT and _SDF_BATCH_STATS["bytes"] + nbytes <= _SDF_BATCH_CACHE_BYTES:
        _SDF_BATCH_CACHE[key] = values.copy()
        _SDF_BATCH_STATS["bytes"] += nbytes
    return values


def _evaluate_sdf_batch_uncached(points, primitives, smooth_k=0.08):
    points = np.asarray(points, dtype=float).reshape(-1, 3)
    if len(points) > 65536:
        return np.concatenate([_evaluate_sdf_batch_uncached(points[i:i + 65536], primitives, smooth_k) for i in range(0, len(points), 65536)])
    if any(spec.get("kind") == "sweep" for spec in primitives):
        bound = None
        for spec in primitives:
            current = _primitive_exterior_bound(points, spec)
            bound = current if bound is None else np.minimum(bound, current)
        near = bound <= 0.05
        if np.any(near) and not np.all(near):
            values = np.array(bound, dtype=float)
            values[near] = _evaluate_sdf_batch_uncached(points[near], primitives, smooth_k)
            return values
    value = None
    for spec in primitives:
        current = _sdf_primitive_batch(points, spec)
        if value is None:
            value = current
            continue
        k = float(spec.get("smoothK", smooth_k))
        mode = spec.get("mode", "union")
        if mode == "subtract":
            value = -_smooth_min_batch(-value, current, k)
        elif mode == "intersect":
            value = -_smooth_min_batch(-value, -current, k)
        else:
            value = _smooth_min_batch(value, current, k)
    return np.ones(len(points)) if value is None else value


def _field_options(tolerance, max_vertices):
    if tolerance is not None:
        tolerance = float(tolerance)
        if not math.isfinite(tolerance) or tolerance < 0:
            raise ValueError("BLENDER_SDF_INVALID")
    if max_vertices is not None:
        max_vertices = int(max_vertices)
        if not 64 <= max_vertices <= FIELD_MESH_MAX_VERTICES:
            raise ValueError("BLENDER_SDF_INVALID")
    return tolerance, max_vertices


def build_sdf_mesh(name, primitives, resolution=24, smooth_k=0.08, tolerance=None, max_vertices=None):
    """Polygonize an implicit union of general SDF primitives. Not an object recipe."""
    if not primitives:
        raise ValueError("BLENDER_SDF_INVALID")
    if np is None:
        mins, maxs = _sdf_bounds(primitives, ribbed_scene=_ribbed_scene(primitives))
        return build_field_mesh(name, lambda point: evaluate_sdf(point, primitives, smooth_k), mins, maxs, resolution)
    requested = int(resolution)
    if not 8 <= requested <= 48:
        raise ValueError("BLENDER_SDF_INVALID")
    tolerance, max_vertices = _field_options(tolerance, max_vertices)
    additive = [spec for spec in primitives if spec.get("mode", "union") == "union"] or list(primitives)
    low, high = (np.asarray(v, dtype=float) for v in _sdf_bounds(additive, pad=0.0, ribbed_scene=_ribbed_scene(additive)))
    blend = max(float(spec.get("smoothK", smooth_k)) for spec in primitives)
    low, high = low - blend * 0.5, high + blend * 0.5
    extent = float((high - low).max())
    if not math.isfinite(extent) or extent <= 0:
        raise ValueError("BLENDER_SDF_INVALID")
    thinnest = min(_sdf_feature_radius(spec) for spec in primitives)
    # Keep thin features at least about two cells across, within a bounded increase.
    wanted = int(math.ceil(extent / max(thinnest, 1e-9))) + 1
    def layout(samples):
        step = extent / (samples - 1)
        return low - 1.5 * step, np.ceil((high - low) / step).astype(int) + 4, step

    ceiling = max(requested, FIELD_MESH_THIN_SAMPLES)
    while ceiling > requested and int(np.prod(layout(ceiling)[1])) > FIELD_MESH_MAX_SAMPLES:
        ceiling -= 4
    effective = max(requested, min(wanted, ceiling))
    field = lambda points: evaluate_sdf_batch(points, primitives, smooth_k)
    budget = max_vertices or FIELD_MESH_DEFAULT_BUDGET
    # Walls formed by subtraction or intersection are only visible once sampled.
    probed = {}
    while effective < ceiling:
        origin, shape, step = layout(effective)
        grid, _ = _sample_grid(field, origin, shape, step)
        if not _undersampled_walls(grid):
            probed[effective] = grid
            break
        effective = min(ceiling, int(math.ceil(effective * 1.5)))

    def attempt(samples):
        origin, shape, step = layout(samples)
        return _adaptive_field_surface(field, origin, shape, step, tolerance, budget, refine=True, exact=True, reduce=True,
                                       grid=probed.pop(samples, None), collapse_target=budget)

    surface = None
    coarsened = False
    while True:
        try:
            surface = attempt(effective)
        except ValueError as error:
            if str(error) != "BLENDER_SDF_EMPTY" or effective >= 64 or coarsened:
                raise
            effective = min(64, effective + 8)
            continue
        owners = _sdf_owners(surface["vertices"], primitives)
        cap = max_vertices or FIELD_MESH_MAX_VERTICES
        if len(surface["vertices"]) > cap and effective > 8:
            effective = max(8, min(effective - 1, int(effective * math.sqrt(cap / len(surface["vertices"])))))
            coarsened = True
            continue
        missed = [index for index, spec in enumerate(primitives)
                  if spec.get("mode", "union") == "union" and owners[index] == 0 and _sdf_visible(field, spec)]
        if missed and effective < 64 and len(surface["vertices"]) < budget and not coarsened:
            effective = min(64, ceiling, int(effective * 1.5))
            continue
        break
    obj = _field_object(name, surface, requested, effective)
    report = json.loads(obj["nyaninjaFieldMesh"])
    report["primitives"] = [{"index": index, "kind": spec.get("kind"), "mode": spec.get("mode", "union"), "vertices": int(owners[index])}
                            for index, spec in enumerate(primitives)]
    report["missedPrimitives"] = missed
    obj["nyaninjaFieldMesh"] = json.dumps(report, sort_keys=True)
    obj["nyaninjaSdfSource"] = json.dumps({"primitives": primitives, "smoothK": smooth_k, "resolution": requested,
                                           "tolerance": tolerance, "maxVertices": max_vertices}, sort_keys=True,
                                          default=lambda value: np.asarray(value).tolist())
    reset_computation_reuse()
    _refine_undersampled_features(obj, budget)
    _coarsen_while_preserved(obj, budget)
    if any(spec.get("kind") == "sweep" for spec in primitives):
        drop_tiny_mesh_components(obj)
        repair_mesh(obj)
        bm = bmesh.new()
        bm.from_mesh(obj.data)
        short = [edge for edge in bm.edges if edge.calc_length() < 0.006]
        if short:
            bmesh.ops.collapse(bm, edges=short)
            bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
            bm.to_mesh(obj.data)
            obj.data.update()
        bm.free()
        topology = analyze_topology(obj)
        if topology.get("signedVolume") is not None and topology["signedVolume"] < 0:
            bm = bmesh.new()
            bm.from_mesh(obj.data)
            bmesh.ops.reverse_faces(bm, faces=bm.faces)
            bm.to_mesh(obj.data)
            bm.free()
            obj.data.update()
    bpy.context.view_layer.update()
    obj["nyaninjaProjectionIdentity"] = _projection_identity(obj)
    return obj


def drop_tiny_mesh_components(obj, min_vertices=24, min_fraction=0.02):
    """Remove marching-cubes debris while keeping every substantial component."""
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.verts.ensure_lookup_table()
    seen = set()
    groups = []
    for vertex in bm.verts:
        if vertex.index in seen:
            continue
        stack = [vertex]
        seen.add(vertex.index)
        group = []
        while stack:
            current = stack.pop()
            group.append(current)
            for edge in current.link_edges:
                other = edge.other_vert(current)
                if other.index not in seen:
                    seen.add(other.index)
                    stack.append(other)
        groups.append(group)
    if len(groups) <= 1:
        bm.free()
        return obj
    largest = max(len(group) for group in groups)
    threshold = max(int(min_vertices), int(largest * min_fraction))
    removed = 0
    for group in groups:
        if len(group) < threshold:
            bmesh.ops.delete(bm, geom=group, context="VERTS")
            removed += 1
    if removed:
        bm.to_mesh(obj.data)
        obj.data.update()
    bm.free()
    return obj


def _refine_undersampled_features(obj, budget):
    """Concentrate local refinement where feature scale or sharp curvature exceeds the mesh."""
    report = measure_feature_report(obj, reuse=True)
    if report.get("preserved") is True:
        return report
    lost = set(report.get("lostFeatures") or [])
    if not lost.intersection({"small_details_below_sampling", "lost_sharp_edges", "lost_thin_wall"}):
        return report
    feature = report.get("smallDetails", {}).get("fieldFeatureSize") or report.get("thinWalls", {}).get("fieldMinThickness")
    if not isinstance(feature, (int, float)) or feature <= 0:
        return report
    remaining = max(0, int(budget) - len(obj.data.vertices))
    if remaining < 32:
        return report
    try:
        refine_local(obj, max(float(feature), 1e-4), int(budget))
    except ValueError:
        return measure_feature_report(obj)
    return measure_feature_report(obj)


def edit_sdf_mesh(obj, primitives, resolution=None):
    """Append primitives to a stored SDF construction and rebuild only that object."""
    stored = obj.get("nyaninjaSdfSource")
    if not isinstance(stored, str) or obj.type != "MESH":
        raise ValueError("BLENDER_SDF_SOURCE_MISSING")
    if obj.data.shape_keys or obj.vertex_groups or obj.modifiers:
        raise ValueError("BLENDER_SDF_EDIT_UNSUPPORTED")
    spec = json.loads(stored)
    combined = spec["primitives"] + list(primitives)
    if len(combined) > 32:
        raise ValueError("BLENDER_SDF_INVALID")
    rebuilt = build_sdf_mesh(obj.name + "Edit", combined, resolution=spec["resolution"] if resolution is None else resolution,
                             smooth_k=spec["smoothK"], tolerance=spec.get("tolerance"), max_vertices=spec.get("maxVertices"))
    previous, replacement = obj.data, rebuilt.data
    for material in previous.materials:
        replacement.materials.append(material)
    if any(poly.use_smooth for poly in previous.polygons):
        for poly in replacement.polygons:
            poly.use_smooth = True
    for key in ("nyaninjaSdfSource", "nyaninjaFieldMesh", "nyaninjaRequestedResolution", "nyaninjaMeshingResolution"):
        obj[key] = rebuilt[key]
    obj.data = replacement
    bpy.data.objects.remove(rebuilt, do_unlink=True)
    if previous.users == 0:
        bpy.data.meshes.remove(previous)
    replacement.name = obj.name
    return obj


def _undersampled_walls(grid):
    """True when many inside samples have outside neighbours on both sides of one axis."""
    inside = grid < 0
    thin = np.zeros(grid.shape, dtype=bool)
    thin[1:-1] |= inside[1:-1] & ~inside[:-2] & ~inside[2:]
    thin[:, 1:-1] |= inside[:, 1:-1] & ~inside[:, :-2] & ~inside[:, 2:]
    thin[:, :, 1:-1] |= inside[:, :, 1:-1] & ~inside[:, :, :-2] & ~inside[:, :, 2:]
    crossings = sum(int((np.diff(inside.astype(np.int8), axis=axis) != 0).sum()) for axis in range(3))
    return int(thin.sum()) > max(8, crossings // 50)


def _sdf_owners(vertices, primitives):
    distances = np.stack([np.abs(_sdf_primitive_batch(vertices, spec)) for spec in primitives], 1)
    return np.bincount(distances.argmin(1), minlength=len(primitives))


def _sdf_visible(field, spec):
    kind = spec.get("kind")
    if kind in ("capsule", "cylinder"):
        probe = (np.asarray(spec["start"], float) + np.asarray(spec["end"], float)) * 0.5
    elif kind == "torus":
        probe = np.asarray(spec["center"], float) + np.array([float(spec["majorRadius"]), 0.0, 0.0])
    elif kind in ("polyline", "sweep"):
        probe = np.asarray(spec["points"][len(spec["points"]) // 2], float)
    else:
        probe = np.asarray(spec["center"], float)
    radius = _sdf_feature_radius(spec)
    shell = probe + np.concatenate([np.eye(3), -np.eye(3)]) * radius * 0.9
    return bool(field(probe[None])[0] < 0) and bool((field(shell) > -radius * 0.5).any())


def _cell_tables():
    corners = np.array([(i & 1, (i >> 1) & 1, (i >> 2) & 1) for i in range(8)])
    edges = [(a, a | bit) for bit in (1, 2, 4) for a in range(8) if not a & bit]
    index = {edge: i for i, edge in enumerate(edges)}
    faces = []
    for bit in (1, 2, 4):
        u, w = [b for b in (1, 2, 4) if b != bit]
        for base in (0, bit):
            cycle = [base, base | u, base | u | w, base | w]
            faces.append((cycle, [index[tuple(sorted((cycle[i], cycle[(i + 1) % 4])))] for i in range(4)]))
    simple = np.ones(256, dtype=bool)
    for mask in range(1, 255):
        groups = _cell_groups(mask, [-1.0 if mask >> i & 1 else 1.0 for i in range(8)], edges, faces)
        simple[mask] = len(groups) == 1
        for cycle, _ in faces:
            bits = [(mask >> c) & 1 for c in cycle]
            if bits[0] == bits[2] and bits[1] == bits[3] and bits[0] != bits[1]:
                simple[mask] = False
    return corners, edges, index, faces, simple


def _cell_groups(mask, values, edges, faces):
    """Group crossing edges of a cell into separate surface sheets."""
    inside = [(mask >> i) & 1 for i in range(8)]
    crossing = [inside[a] != inside[b] for a, b in edges]
    parent = list(range(12))

    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    for cycle, face_edges in faces:
        hits = [i for i in range(4) if crossing[face_edges[i]]]
        if len(hits) == 2:
            parent[find(face_edges[hits[0]])] = find(face_edges[hits[1]])
        elif len(hits) == 4:
            # Both cells sharing this face read the same corners, so they agree.
            center_inside = sum(values[c] for c in cycle) < 0
            for i in range(4):
                if bool(inside[cycle[i]]) != center_inside:
                    parent[find(face_edges[i])] = find(face_edges[(i - 1) % 4])
    groups = {}
    for edge in range(12):
        if crossing[edge]:
            groups.setdefault(find(edge), []).append(edge)
    return list(groups.values())


def _tangled_face(groups, faces):
    for group in groups:
        for cycle, face_edges in faces:
            if sum(edge in group for edge in face_edges) > 2:
                return cycle
    return None


def _untangle_grid(grid, corners, edges, faces, simple_table):
    """Flip the weakest sample of a checkerboard face whose sheet would cross it twice."""
    nx, ny, nz = grid.shape
    flipped = set()
    for _ in range(32):
        inside = grid < 0
        mask = np.zeros((nx - 1, ny - 1, nz - 1), np.uint8)
        for i, (x, y, z) in enumerate(corners):
            mask |= inside[x:nx - 1 + x, y:ny - 1 + y, z:nz - 1 + z].astype(np.uint8) << i
        tangled = np.argwhere(~simple_table[mask])
        changed = False
        for cell in tangled:
            idx = cell + corners
            values = grid[idx[:, 0], idx[:, 1], idx[:, 2]].tolist()
            current = sum(1 << i for i, v in enumerate(values) if v < 0)
            if current in (0, 255) or simple_table[current]:
                continue
            cycle = _tangled_face(_cell_groups(current, values, edges, faces), faces)
            if cycle is None:
                continue
            fresh = [c for c in cycle if tuple(idx[c]) not in flipped]
            interior = [c for c in fresh if ((idx[c] > 0) & (idx[c] < np.array(grid.shape) - 1)).all()]
            if not fresh:
                continue
            weakest = min(interior or fresh, key=lambda c: abs(values[c]))
            value = values[weakest]
            key = tuple(idx[weakest])
            grid[key] = -value if value != 0 else -1e-9
            flipped.add(key)
            changed = True
        if not changed:
            break
    return len(flipped)


_CELL_TABLES = None


def _sample_grid(field, origin, shape, step):
    axes = [origin[i] + np.arange(shape[i]) * step for i in range(3)]
    points = np.stack(np.meshgrid(*axes, indexing="ij"), -1).reshape(-1, 3)
    return np.array(field(points), dtype=float).reshape(tuple(shape)), len(points)


def _field_gradient(field, points, eps):
    offsets = np.eye(3) * eps
    stacked = np.concatenate([points + o for o in offsets] + [points - o for o in offsets])
    values = field(stacked).reshape(6, len(points))
    return ((values[:3] - values[3:]) / (2 * eps)).T


def _project_to_field(field, points, limit, eps, steps=3):
    start = points.copy()
    moved = points.copy()
    for _ in range(steps):
        value = field(moved)
        grad = _field_gradient(field, moved, eps)
        norm2 = (grad * grad).sum(1)
        valid = norm2 > 1e-12
        moved[valid] -= (value[valid] / norm2[valid])[:, None] * grad[valid]
        delta = moved - start
        length = _norm(delta)
        over = length > limit
        moved[over] = start[over] + delta[over] * (limit / length[over])[:, None]
    return moved


def _field_distance(field, points, eps):
    value = field(points)
    grad = _norm(_field_gradient(field, points, eps))
    valid = grad > 1e-6
    return np.where(valid, np.abs(value) / np.where(valid, grad, 1.0), 0.0)


def _face_normals(vertices, faces):
    a, b, c = vertices[faces[:, 0]], vertices[faces[:, 1]], vertices[faces[:, 2]]
    if faces.shape[1] == 4:
        return np.cross(c - a, vertices[faces[:, 3]] - b)
    return np.cross(b - a, c - a)


def _keep_orientation(before, after, quads):
    """Revert vertices of any face that the placement would flip or collapse."""
    n0, n1 = _face_normals(before, quads), _face_normals(after, quads)
    bad = ((n0 * n1).sum(1) <= 0) | (_norm(n1) < 0.05 * _norm(n0))
    if bad.any():
        after = after.copy()
        idx = np.unique(quads[bad])
        after[idx] = before[idx]
    return after


def _collapse_flat_edges(verts, faces, tolerance, target=0):
    """Deterministic half-edge collapse bounded by accumulated normal deviation."""
    points = [tuple(p) for p in verts.tolist()]
    tris = faces.tolist()
    owners = [set() for _ in points]
    for index, (a, b, c) in enumerate(tris):
        owners[a].add(index)
        owners[b].add(index)
        owners[c].add(index)
    error = [0.0] * len(points)
    sqrt = math.sqrt
    count = len(points)
    live = list(range(len(points)))
    for _ in range(30):
        touched = bytearray(len(points))
        changed = 0
        for u in live:
            around = owners[u]
            if not around or touched[u]:
                continue
            if count <= target:
                break
            ux, uy, uz = points[u]
            nx = ny = nz = 0.0
            ring = set()
            fan = []
            for index in around:
                a, b, c = tris[index]
                ax, ay, az = points[a]
                bx, by, bz = points[b]
                cx, cy, cz = points[c]
                px, py, pz, qx, qy, qz = bx - ax, by - ay, bz - az, cx - ax, cy - ay, cz - az
                x, y, z = py * qz - pz * qy, pz * qx - px * qz, px * qy - py * qx
                nx += x
                ny += y
                nz += z
                fan.append((a, b, c, x, y, z))
                ring.update((a, b, c))
            ring.discard(u)
            length = sqrt(nx * nx + ny * ny + nz * nz)
            if length <= 1e-20:
                continue
            nx, ny, nz = nx / length, ny / length, nz / length
            best = None
            for w in ring:
                if touched[w]:
                    continue
                wx, wy, wz = points[w]
                dx, dy, dz = wx - ux, wy - uy, wz - uz
                cost = max(error[u], error[w]) + abs(dx * nx + dy * ny + dz * nz)
                if cost > tolerance:
                    continue
                key = (cost + 0.01 * sqrt(dx * dx + dy * dy + dz * dz), w, cost)
                if best is None or key < best:
                    best = key
            if best is None:
                continue
            _, w, cost = best
            keep = owners[w]
            other = set()
            for index in keep:
                other.update(tris[index])
            if len(ring & other) != 3:
                continue
            target_point = points[w]
            valid = True
            for a, b, c, x, y, z in fan:
                if w in (a, b, c):
                    continue
                ax, ay, az = target_point if a == u else points[a]
                bx, by, bz = target_point if b == u else points[b]
                cx, cy, cz = target_point if c == u else points[c]
                px, py, pz, qx, qy, qz = bx - ax, by - ay, bz - az, cx - ax, cy - ay, cz - az
                mx, my, mz = py * qz - pz * qy, pz * qx - px * qz, px * qy - py * qx
                scale = (mx * mx + my * my + mz * mz) * (x * x + y * y + z * z)
                if scale <= 1e-30 or mx * x + my * y + mz * z <= 0.5 * sqrt(scale):
                    valid = False
                    break
            if not valid:
                continue
            for index in around:
                tri = tris[index]
                if w in tri:
                    for corner in tri:
                        if corner != u:
                            owners[corner].discard(index)
                    tris[index] = None
                else:
                    tri[tri.index(u)] = w
                    keep.add(index)
            owners[u] = ()
            error[w] = cost
            for corner in ring:
                touched[corner] = 1
            count -= 1
            changed += 1
        if changed < 8 or count <= target:
            break
        live = [i for i in live if owners[i]]
    reduced = np.array([tri for tri in tris if tri is not None], dtype=np.int64)
    used, inverse = np.unique(reduced.ravel(), return_inverse=True)
    return verts[used], inverse.reshape(-1, 3)


def _adaptive_field_surface(field, origin, shape, step, tolerance, budget, refine, exact, reduce=False, grid=None, collapse_target=None):
    global _CELL_TABLES
    if _CELL_TABLES is None:
        _CELL_TABLES = _cell_tables()
    corners, edges, edge_index, faces, simple_table = _CELL_TABLES
    shape = np.asarray(shape, dtype=int)
    if grid is None:
        grid, evaluated = _sample_grid(field, origin, shape, step)
    else:
        evaluated = grid.size
    if not np.isfinite(grid).all():
        raise ValueError("BLENDER_SDF_INVALID")
    flips = _untangle_grid(grid, corners, edges, faces, simple_table)
    inside = grid < 0
    nx, ny, nz = shape
    mask = np.zeros((nx - 1, ny - 1, nz - 1), np.uint8)
    for i, (x, y, z) in enumerate(corners):
        mask |= inside[x:nx - 1 + x, y:ny - 1 + y, z:nz - 1 + z].astype(np.uint8) << i
    cells = np.argwhere((mask != 0) & (mask != 255))
    if len(cells) < 4:
        raise ValueError("BLENDER_SDF_EMPTY")
    cell_mask = mask[cells[:, 0], cells[:, 1], cells[:, 2]]
    corner_idx = cells[:, None, :] + corners[None]
    values = grid[corner_idx[..., 0], corner_idx[..., 1], corner_idx[..., 2]]
    ea = np.array([a for a, _ in edges])
    eb = np.array([b for _, b in edges])
    va, vb = values[:, ea], values[:, eb]
    crossing = (va < 0) != (vb < 0)
    denom = np.where(crossing, va - vb, 1.0)
    t = np.clip(np.where(np.abs(denom) < 1e-12, 0.5, va / np.where(np.abs(denom) < 1e-12, 1.0, denom)), 0.0, 1.0)
    local = corners[ea][None] + (corners[eb] - corners[ea])[None] * t[..., None]
    hits = origin + (cells[:, None, :] + local) * step

    edge_vertex = np.repeat(np.arange(len(cells))[:, None], 12, 1)
    owners = [np.arange(len(cells))]
    sheets = [crossing.copy()]
    extra = 0
    for c in np.flatnonzero(~simple_table[cell_mask]):
        groups = _cell_groups(int(cell_mask[c]), values[c].tolist(), edges, faces)
        sheets[0][c] = False
        for gi, group in enumerate(groups):
            if gi == 0:
                sheets[0][c, group] = True
                continue
            row = np.zeros((1, 12), dtype=bool)
            row[0, group] = True
            sheets.append(row)
            owners.append(np.array([c]))
            edge_vertex[c, group] = len(cells) + extra
            extra += 1
    owner = np.concatenate(owners)
    sheet = np.concatenate(sheets)
    sheet_hits = hits[owner]
    count = sheet.sum(1)
    centroid = (sheet_hits * sheet[..., None]).sum(1) / count[:, None]

    cell_id = -np.ones(mask.shape, np.int64)
    cell_id[cells[:, 0], cells[:, 1], cells[:, 2]] = np.arange(len(cells))
    quads = []
    for axis in range(3):
        u, w = (axis + 1) % 3, (axis + 2) % 3
        first, second = [slice(None)] * 3, [slice(None)] * 3
        first[axis], second[axis] = slice(0, -1), slice(1, None)
        a, b = inside[tuple(first)], inside[tuple(second)]
        e = np.argwhere(a != b)
        e = e[(e[:, u] > 0) & (e[:, w] > 0) & (e[:, u] < shape[u] - 1) & (e[:, w] < shape[w] - 1)]
        flip = ~inside[e[:, 0], e[:, 1], e[:, 2]]
        quad = np.empty((len(e), 4), np.int64)
        for j, (du, dw) in enumerate(((1, 1), (0, 1), (0, 0), (1, 0))):
            c = e.copy()
            c[:, u] -= du
            c[:, w] -= dw
            start = (du << u) | (dw << w)
            quad[:, j] = edge_vertex[cell_id[c[:, 0], c[:, 1], c[:, 2]], edge_index[(start, start | (1 << axis))]]
        quad[flip] = quad[flip][:, ::-1]
        quads.append(quad)
    quads = np.concatenate(quads)
    if len(quads) < 4:
        raise ValueError("BLENDER_SDF_EMPTY")

    eps = step * 0.02
    normals = np.zeros_like(hits)
    if exact:
        normals[crossing] = _field_gradient(field, hits[crossing], eps)
    else:
        grid_grad = np.stack(np.gradient(grid, step), -1)
        cg = grid_grad[corner_idx[..., 0], corner_idx[..., 1], corner_idx[..., 2]]
        normals = cg[:, ea] * (1 - t[..., None]) + cg[:, eb] * t[..., None]
    normals = normals / np.maximum(_norm(normals), 1e-12)[..., None]
    sheet_normals = normals[owner] * sheet[..., None]
    rel = sheet_hits - centroid[:, None]
    ata = np.einsum("vei,vej->vij", sheet_normals, sheet_normals) + np.eye(3) * 0.05
    atb = np.einsum("vei,ve->vi", sheet_normals, (sheet_normals * rel).sum(-1))
    placed = centroid + np.linalg.solve(ata, atb[..., None])[..., 0]
    cell_low = origin + cells[owner] * step
    placed = np.clip(placed, cell_low - 0.1 * step, cell_low + 1.1 * step)
    if exact:
        placed = _project_to_field(field, placed, step * 0.5, eps, steps=2)
    vertices = _keep_orientation(centroid, placed, quads)

    used = np.zeros(len(vertices), dtype=bool)
    used[quads.ravel()] = True
    if not used.all():
        remap = np.cumsum(used) - 1
        vertices, quads = vertices[used], remap[quads]

    base_vertices = len(vertices)
    tris = np.zeros((0, 3), np.int64)
    reduced = False
    if reduce and base_vertices > budget:
        full = np.concatenate([quads[:, [0, 1, 2]], quads[:, [0, 2, 3]]])
        limit_error = step * 0.06 if not tolerance else min(step * 0.06, tolerance * 0.5)
        target = budget if collapse_target is None else max(64, min(int(collapse_target), budget))
        collapsed, collapsed_tris = _collapse_flat_edges(vertices, full, limit_error, target=target)
        if len(collapsed) < base_vertices * 0.9:
            vertices, tris, quads = collapsed, collapsed_tris, np.zeros((0, 4), np.int64)
            reduced = True
    levels = 0
    if refine and tolerance != 0:
        target = tolerance if tolerance is not None else step * 0.1
        limit = min(budget, FIELD_MESH_MAX_VERTICES)
        if tolerance is None:
            limit = min(limit, max(base_vertices * 2, 1500))
        for _ in range(3):
            refined = _refine_surface(field, vertices, quads, tris, target, step, limit, eps)
            if refined is None:
                break
            vertices, quads, tris = refined
            levels += 1
    else:
        target = 0.0
    deviation = None
    if exact or refine:
        centers = np.concatenate([vertices[quads].mean(1), vertices[tris].mean(1)])
        sample = centers[::max(1, len(centers) // 4000)]
        dist = _field_distance(field, sample, eps) if exact else np.abs(field(sample))
        deviation = {"mean": round(float(dist.mean()), 6), "p95": round(float(np.percentile(dist, 95)), 6), "max": round(float(dist.max()), 6)}
    return {"vertices": vertices, "quads": quads, "tris": tris, "step": step, "baseVertices": base_vertices,
            "refinementLevels": levels, "tolerance": target, "deviation": deviation, "samples": evaluated, "untangled": flips, "reduced": reduced}


def _refine_surface(field, vertices, quads, tris, target, step, limit, eps):
    budget = limit - len(vertices)
    if budget <= 0:
        return None
    q_edges = np.stack([quads, np.roll(quads, -1, 1)], -1).reshape(-1, 2)
    t_edges = np.stack([tris, np.roll(tris, -1, 1)], -1).reshape(-1, 2)
    unique, inverse = np.unique(np.sort(np.concatenate([q_edges, t_edges]), 1), axis=0, return_inverse=True)
    inverse = inverse.reshape(-1)
    q_inv = inverse[:len(q_edges)].reshape(-1, 4)
    t_inv = inverse[len(q_edges):].reshape(-1, 3)
    mid = (vertices[unique[:, 0]] + vertices[unique[:, 1]]) * 0.5
    length = _norm(vertices[unique[:, 0]] - vertices[unique[:, 1]])
    error = np.abs(field(mid))
    candidate = np.flatnonzero((error > target * 0.5) & (length > target * 2))
    if not len(candidate):
        return None
    error = np.zeros_like(error)
    error[candidate] = _field_distance(field, mid[candidate], eps)
    split = error > target
    if not split.any():
        return None
    if split.sum() > budget:
        chosen = np.flatnonzero(split)
        keep = chosen[np.argsort(-error[chosen], kind="stable")[:budget]]
        split = np.zeros_like(split)
        split[keep] = True
    new = _project_to_field(field, mid[split], step * 0.5, eps)
    ids = -np.ones(len(unique), np.int64)
    ids[split] = len(vertices) + np.arange(int(split.sum()))
    vertices = np.concatenate([vertices, new])

    q_ids = ids[q_inv]
    touched = (q_ids >= 0).any(1)
    tq, ti = quads[touched], q_ids[touched]
    # Choose the shorter diagonal when triangulating a touched quad.
    alt = _norm(vertices[tq[:, 1]] - vertices[tq[:, 3]]) < _norm(vertices[tq[:, 0]] - vertices[tq[:, 2]])
    tq = np.where(alt[:, None], np.roll(tq, -1, 1), tq)
    ti = np.where(alt[:, None], np.roll(ti, -1, 1), ti)
    none = -np.ones(len(tq), np.int64)
    work = np.concatenate([tris, tq[:, [0, 1, 2]], tq[:, [0, 2, 3]]])
    mids = np.concatenate([ids[t_inv], np.stack([ti[:, 0], ti[:, 1], none], 1), np.stack([none, ti[:, 2], ti[:, 3]], 1)])
    k = (mids >= 0).sum(1)
    out = [work[k == 0]]
    for r in range(3):
        a, b, c = work[:, r], work[:, (r + 1) % 3], work[:, (r + 2) % 3]
        mab, mbc = mids[:, r], mids[:, (r + 1) % 3]
        s = (k == 1) & (mab >= 0)
        out += [np.stack([a[s], mab[s], c[s]], 1), np.stack([mab[s], b[s], c[s]], 1)]
        s = (k == 2) & (mab >= 0) & (mbc >= 0)
        out += [np.stack([mab[s], b[s], mbc[s]], 1), np.stack([a[s], mab[s], mbc[s]], 1), np.stack([a[s], mbc[s], c[s]], 1)]
    s = k == 3
    a, b, c = work[s].T
    mab, mbc, mca = mids[s].T
    out += [np.stack([a, mab, mca], 1), np.stack([mab, b, mbc], 1), np.stack([mca, mbc, c], 1), np.stack([mab, mbc, mca], 1)]
    result = np.concatenate(out)
    kept = quads[~touched]
    if len(result) + len(kept) > FIELD_MESH_MAX_FACES:
        return None
    return vertices, kept, result


def _field_object(name, surface, requested, effective):
    vertices, quads, tris = surface["vertices"], surface["quads"], surface["tris"]
    if not np.isfinite(vertices).all():
        raise ValueError("BLENDER_SDF_INVALID")
    all_tris = np.concatenate([quads[:, [0, 1, 2]], quads[:, [0, 2, 3]], tris])
    a, b, c = vertices[all_tris[:, 0]], vertices[all_tris[:, 1]], vertices[all_tris[:, 2]]
    if np.einsum("ij,ij->i", a, np.cross(b, c)).sum() < 0:
        quads, tris = quads[:, ::-1], tris[:, ::-1]
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(vertices.tolist(), [], quads.tolist() + tris.tolist())
    mesh.update()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    obj["nyaninjaRequestedResolution"] = requested
    obj["nyaninjaMeshingResolution"] = effective
    obj["nyaninjaFieldMesh"] = json.dumps({
        "method": "manifold_surface_nets",
        "cellSize": round(float(surface["step"]), 6),
        "samples": int(surface["samples"]),
        "baseVertices": int(surface["baseVertices"]),
        "refinementLevels": int(surface["refinementLevels"]),
        "tolerance": round(float(surface["tolerance"]), 6),
        "deviation": surface["deviation"],
        "untangledSamples": int(surface["untangled"]),
        "reduced": bool(surface.get("reduced", False)),
    }, sort_keys=True)
    return obj


def field_mesh_report(obj):
    raw = obj.get("nyaninjaFieldMesh")
    return json.loads(raw) if isinstance(raw, str) else None


def _polygonize_field_mesh(name, field_fn, mins, maxs, resolution=24):
    """Polygonize any signed field function; negative values are inside."""
    mins, maxs = [float(v) for v in mins], [float(v) for v in maxs]
    n = int(resolution)
    if len(mins) != 3 or len(maxs) != 3 or not 8 <= n <= 48 or any(not (maxs[i] > mins[i]) for i in range(3)):
        raise ValueError("BLENDER_SDF_INVALID")
    step = [(maxs[i] - mins[i]) / max(1, n - 1) for i in range(3)]
    field = [[[0.0 for _ in range(n)] for _ in range(n)] for _ in range(n)]
    for ix in range(n):
        for iy in range(n):
            for iz in range(n):
                point = (mins[0] + ix * step[0], mins[1] + iy * step[1], mins[2] + iz * step[2])
                value = float(field_fn(point))
                if not math.isfinite(value):
                    raise ValueError("BLENDER_SDF_INVALID")
                field[ix][iy][iz] = value
    verts = []
    faces = []
    cell_vertex = {}

    def edge_point(a, b, va, vb):
        t = 0.5 if abs(vb - va) < 1e-9 else va / (va - vb)
        t = max(0.0, min(1.0, t))
        return tuple(a[i] + (b[i] - a[i]) * t for i in range(3))

    def cell_point(ix, iy, iz):
        if not (0 <= ix < n - 1 and 0 <= iy < n - 1 and 0 <= iz < n - 1):
            return None
        key = (ix, iy, iz)
        if key in cell_vertex:
            return cell_vertex[key]
        corners = []
        values = []
        for dx, dy, dz in ((0, 0, 0), (1, 0, 0), (1, 1, 0), (0, 1, 0), (0, 0, 1), (1, 0, 1), (1, 1, 1), (0, 1, 1)):
            corners.append((mins[0] + (ix + dx) * step[0], mins[1] + (iy + dy) * step[1], mins[2] + (iz + dz) * step[2]))
            values.append(field[ix + dx][iy + dy][iz + dz])
        crossings = []
        edges = ((0, 1), (1, 2), (2, 3), (3, 0), (4, 5), (5, 6), (6, 7), (7, 4), (0, 4), (1, 5), (2, 6), (3, 7))
        for a, b in edges:
            if (values[a] < 0) != (values[b] < 0):
                crossings.append(edge_point(corners[a], corners[b], values[a], values[b]))
        if not crossings:
            cell_vertex[key] = None
            return None
        point = tuple(sum(item[i] for item in crossings) / len(crossings) for i in range(3))
        cell_vertex[key] = len(verts)
        verts.append(point)
        return cell_vertex[key]

    def emit_quad(cells, flip):
        quad = [cell_point(*cell) for cell in cells]
        if any(item is None for item in quad) or len(set(quad)) < 3:
            return
        faces.append(list(reversed(quad)) if flip else quad)

    for ix in range(n - 1):
        for iy in range(n - 1):
            for iz in range(n - 1):
                cell_point(ix, iy, iz)
    for ix in range(n - 1):
        for iy in range(n):
            for iz in range(n):
                if (field[ix][iy][iz] < 0) != (field[ix + 1][iy][iz] < 0):
                    emit_quad(((ix, iy - 1, iz - 1), (ix, iy, iz - 1), (ix, iy, iz), (ix, iy - 1, iz)), field[ix][iy][iz] >= 0)
    for ix in range(n):
        for iy in range(n - 1):
            for iz in range(n):
                if (field[ix][iy][iz] < 0) != (field[ix][iy + 1][iz] < 0):
                    emit_quad(((ix - 1, iy, iz - 1), (ix, iy, iz - 1), (ix, iy, iz), (ix - 1, iy, iz)), field[ix][iy][iz] < 0)
    for ix in range(n):
        for iy in range(n):
            for iz in range(n - 1):
                if (field[ix][iy][iz] < 0) != (field[ix][iy][iz + 1] < 0):
                    emit_quad(((ix - 1, iy - 1, iz), (ix, iy - 1, iz), (ix, iy, iz), (ix - 1, iy, iz)), field[ix][iy][iz] >= 0)
    if len(verts) < 4 or len(faces) < 4:
        raise ValueError("BLENDER_SDF_EMPTY")
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    mesh.update()
    bm = bmesh.new()
    bm.from_mesh(mesh)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(mesh)
    bm.free()
    mesh.update()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def build_field_mesh(name, field_fn, mins, maxs, resolution=24, tolerance=None, max_vertices=None, vectorized=False):
    """Polygonize a signed field; negative values are inside.

    With vectorized=True, field_fn receives an (n, 3) numpy array. tolerance is the
    world-space deviation that triggers local refinement; 0 disables refinement.
    """
    requested = int(resolution)
    if not 8 <= requested <= 48:
        raise ValueError("BLENDER_SDF_INVALID")
    if np is None:
        return _legacy_field_mesh(name, field_fn, mins, maxs, requested)
    tolerance, max_vertices = _field_options(tolerance, max_vertices)
    low, high = np.asarray([float(v) for v in mins]), np.asarray([float(v) for v in maxs])
    if low.shape != (3,) or high.shape != (3,) or not (np.isfinite(low).all() and np.isfinite(high).all()) or not (high > low).all():
        raise ValueError("BLENDER_SDF_INVALID")
    if vectorized:
        def field(points):
            values = np.asarray(field_fn(points), dtype=float).reshape(-1)
            if len(values) != len(points) or not np.isfinite(values).all():
                raise ValueError("BLENDER_SDF_INVALID")
            return values
    else:
        def field(points):
            values = np.fromiter((float(field_fn(tuple(p))) for p in points.tolist()), dtype=float, count=len(points))
            if not np.isfinite(values).all():
                raise ValueError("BLENDER_SDF_INVALID")
            return values
    step = float((high - low).max()) / (requested - 1)
    shape = np.maximum(np.ceil((high - low) / step - 1e-9).astype(int) + 1, 3)
    budget = max_vertices or FIELD_MESH_DEFAULT_BUDGET
    refine = bool(vectorized) if tolerance is None else tolerance > 0
    surface = _adaptive_field_surface(field, low, shape, step, tolerance, budget, refine=refine, exact=bool(vectorized))
    return _field_object(name, surface, requested, requested)


def _legacy_field_mesh(name, field_fn, mins, maxs, requested):
    candidates = [requested]
    for delta in (4, 8, 12, 16, -4, -8):
        alt = requested + delta
        if 8 <= alt <= 48 and alt not in candidates:
            candidates.append(alt)
    fallback = None
    for candidate in candidates:
        obj = _polygonize_field_mesh(name if fallback is None else name + "Retry", field_fn, mins, maxs, candidate)
        closed = analyze_topology(obj).get("closed") is True
        if closed:
            if fallback is not None:
                bpy.data.objects.remove(fallback, do_unlink=True)
                obj.name = name
                if obj.data:
                    obj.data.name = name
            obj["nyaninjaRequestedResolution"] = requested
            obj["nyaninjaMeshingResolution"] = candidate
            return obj
        if fallback is None:
            fallback = obj
        else:
            bpy.data.objects.remove(obj, do_unlink=True)
    if fallback is not None:
        fallback["nyaninjaRequestedResolution"] = requested
        fallback["nyaninjaMeshingResolution"] = requested
    return fallback


def build_mesh(name, vertices, faces):
    """Create a mesh from explicit vertices and faces, for example a computed surface."""
    if not 3 <= len(vertices) <= 20000 or not 1 <= len(faces) <= 40000:
        raise ValueError("BLENDER_MESH_INVALID")
    points = [tuple(float(c) for c in v) for v in vertices]
    if any(len(v) != 3 or not all(math.isfinite(c) for c in v) for v in points):
        raise ValueError("BLENDER_MESH_INVALID")
    polygons = [tuple(int(i) for i in f) for f in faces]
    if any(len(f) < 3 or len(set(f)) != len(f) or min(f) < 0 or max(f) >= len(points) for f in polygons):
        raise ValueError("BLENDER_MESH_INVALID")
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(points, [], polygons)
    mesh.validate()
    mesh.update()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def analyze_topology(obj):
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.transform(obj.matrix_world)
    boundary = sum(1 for e in bm.edges if e.is_boundary)
    non_manifold = sum(1 for e in bm.edges if not e.is_manifold)
    loose = sum(1 for v in bm.verts if not v.link_edges)
    degenerate = sum(1 for f in bm.faces if f.calc_area() <= 1e-10)
    inconsistent = sum(1 for e in bm.edges if e.is_manifold and not e.is_contiguous)
    area = sum(f.calc_area() for f in bm.faces)
    closed = bool(bm.faces) and non_manifold == 0
    volume = bm.calc_volume(signed=True) if closed else None
    report = {
        "name": obj.name,
        "vertices": len(bm.verts),
        "edges": len(bm.edges),
        "faces": len(bm.faces),
        "boundaryEdges": boundary,
        "nonManifoldEdges": non_manifold,
        "looseVertices": loose,
        "degenerateFaces": degenerate,
        "inconsistentNormalEdges": inconsistent,
        "closed": closed,
        "surfaceArea": round(area, 6),
        "signedVolume": None if volume is None else round(volume, 6),
        "normalsOutward": None if volume is None else volume > 0,
    }
    bm.free()
    report["components"] = count_connected_components(obj)
    return report


def _world_bvh(obj):
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.transform(obj.matrix_world)
    tree = BVHTree.FromBMesh(bm)
    points = [v.co.copy() for v in bm.verts]
    bm.free()
    return tree, points


def surface_deviation(points, obj):
    tree, _ = _world_bvh(obj)
    step = max(1, len(points) // 2000)
    worst = 0.0
    for point in points[::step]:
        hit = tree.find_nearest(point)
        if not hit or hit[3] is None:
            return math.inf
        worst = max(worst, hit[3])
    return worst


COVERAGE_MAX_SAMPLES = 8000
COVERAGE_GRID_SAMPLES = 48


SDF_OBSERVE_VERSION = "sdf-observe-v1"
_SOURCE_OBSERVATIONS = {}
_MESH_OBSERVATIONS = {}
_MESH_SNAPSHOT = {"identity": None, "vertices": None, "faces": None, "centers": None, "normals": None}
_REUSE_STATS = {
    "hits": 0, "misses": 0, "sourceDigest": None, "meshIdentity": None,
    "identityState": "unknown", "requiredIdentities": ["sourceDigest", "meshIdentity", "capabilityVersion"],
    "impact": None
}
REQUIRED_OBSERVATION_IDENTITIES = ("sourceDigest", "meshIdentity", "capabilityVersion")


def _projection_identity(obj):
    """Exact geometry and coordinate-frame identity for destructive projection."""
    mesh = obj.data
    hashed = hashlib.sha256()
    hashed.update((_source_digest(obj) or "").encode("ascii"))
    for row in obj.matrix_world:
        for value in row:
            hashed.update(float(value).hex().encode("ascii") + b";")
    hashed.update(("%d:%d:%d:" % (len(mesh.vertices), len(mesh.edges), len(mesh.polygons))).encode("ascii"))
    for vertex in mesh.vertices:
        for value in vertex.co:
            hashed.update(float(value).hex().encode("ascii") + b";")
    for edge in mesh.edges:
        hashed.update(("%d,%d;" % tuple(edge.vertices)).encode("ascii"))
    for poly in mesh.polygons:
        hashed.update((",".join(str(i) for i in poly.vertices) + ";").encode("ascii"))
    return hashed.hexdigest()


def projection_source_status(obj):
    """Do not authorize projection from an unbound or modified source mesh."""
    if not _source_digest(obj):
        return {"applicable": False, "reason": "SDF_SOURCE_MISSING"}
    recorded = obj.get("nyaninjaProjectionIdentity")
    if not isinstance(recorded, str) or len(recorded) != 64:
        return {"applicable": False, "reason": "SDF_PROJECTION_IDENTITY_MISSING"}
    bpy.context.view_layer.update()
    if obj.data.shape_keys or len(obj.modifiers):
        return {"applicable": False, "reason": "SDF_PROJECTION_DEFORMATION_UNSUPPORTED"}
    if recorded != _projection_identity(obj):
        return {"applicable": False, "reason": "SDF_PROJECTION_IDENTITY_CHANGED"}
    return {"applicable": True, "reason": "SDF_PROJECTION_IDENTITY_MATCH"}


def sdf_source_field(obj):
    stored = obj.get("nyaninjaSdfSource")
    if not isinstance(stored, str):
        raise ValueError("BLENDER_SDF_SOURCE_MISSING")
    spec = json.loads(stored)
    primitives = spec.get("primitives")
    if not isinstance(primitives, list) or not primitives:
        raise ValueError("BLENDER_SDF_SOURCE_MISSING")
    smooth_k = float(spec.get("smoothK", 0.08))
    return spec, lambda points: evaluate_sdf_batch(points, primitives, smooth_k)


def reset_computation_reuse():
    _SOURCE_OBSERVATIONS.clear()
    _MESH_OBSERVATIONS.clear()
    _MESH_SNAPSHOT.update({"identity": None, "vertices": None, "faces": None, "centers": None, "normals": None})
    _REUSE_STATS.update({
        "hits": 0, "misses": 0, "sourceDigest": None, "meshIdentity": None,
        "identityState": "unknown", "requiredIdentities": list(REQUIRED_OBSERVATION_IDENTITIES),
        "impact": None
    })


def observation_identity(obj):
    scene = obj.get("nyaninjaSceneDigest")
    return {
        "sourceDigest": _source_digest(obj),
        "meshIdentity": _mesh_digest(obj) if getattr(obj, "data", None) is not None else None,
        "capabilityVersion": SDF_OBSERVE_VERSION,
        "sceneDigest": scene if isinstance(scene, str) and len(scene) == 64 else None
    }


def compare_observation_identity(recorded, current, require=None):
    """Match #841 evidence identity: missing required fields stay unknown, never same."""
    required = [key for key in (require or REQUIRED_OBSERVATION_IDENTITIES) if isinstance(key, str)]
    recorded = recorded if isinstance(recorded, dict) else {}
    current = current if isinstance(current, dict) else {}
    missing = []
    mismatched = []
    for key in required:
        left = recorded.get(key)
        right = current.get(key)
        if not isinstance(left, str) or not left or not isinstance(right, str) or not right:
            missing.append(key)
        elif left != right:
            mismatched.append(key)
    if mismatched:
        return {"state": "changed", "applicable": False, "missing": missing, "mismatched": mismatched}
    if missing:
        return {"state": "unknown", "applicable": False, "missing": missing, "mismatched": []}
    return {"state": "same", "applicable": True, "missing": [], "mismatched": []}


def computation_reuse_stats():
    return {
        "hits": int(_REUSE_STATS["hits"]),
        "misses": int(_REUSE_STATS["misses"]),
        "sourceDigest": _REUSE_STATS["sourceDigest"],
        "meshIdentity": _REUSE_STATS["meshIdentity"],
        "algorithmVersion": SDF_OBSERVE_VERSION,
        "capabilityVersion": SDF_OBSERVE_VERSION,
        "identityState": _REUSE_STATS["identityState"],
        "requiredIdentities": list(_REUSE_STATS["requiredIdentities"]),
        "impact": _REUSE_STATS["impact"],
        "sdfBatch": sdf_batch_reuse_stats()
    }


def _mesh_arrays_for_impact(obj):
    vertices = [(round(v.co.x, 7), round(v.co.y, 7), round(v.co.z, 7)) for v in obj.data.vertices]
    faces = [tuple(poly.vertices) for poly in obj.data.polygons]
    return vertices, faces


def observation_impact(obj):
    """Return local changed faces, or unknown when the impact region cannot be proven."""
    vertices, faces = _mesh_arrays_for_impact(obj)
    previous_vertices = _MESH_SNAPSHOT.get("vertices")
    previous_faces = _MESH_SNAPSHOT.get("faces")
    if previous_vertices is None or previous_faces is None:
        impact = {"state": "unknown", "reason": "IMPACT_REGION_UNKNOWN", "fallback": "full", "changedFaces": None}
    elif previous_faces != faces or len(previous_vertices) != len(vertices):
        impact = {"state": "unknown", "reason": "CONNECTIVITY_CHANGED", "fallback": "full", "changedFaces": None}
    else:
        moved = {index for index, (before, after) in enumerate(zip(previous_vertices, vertices)) if before != after}
        if not moved:
            impact = {"state": "same", "reason": None, "fallback": None, "changedFaces": 0}
        else:
            changed = sum(1 for face in faces if any(index in moved for index in face))
            impact = {"state": "local", "reason": None, "fallback": None, "changedFaces": changed, "movedVertices": len(moved)}
    _REUSE_STATS["impact"] = impact
    return impact


def _remember_mesh_snapshot(obj, centers=None, normals=None):
    vertices, faces = _mesh_arrays_for_impact(obj)
    _MESH_SNAPSHOT.update({
        "identity": _mesh_digest(obj),
        "vertices": vertices,
        "faces": faces,
        "centers": centers,
        "normals": normals
    })


def _source_digest(obj):
    stored = obj.get("nyaninjaSdfSource")
    if not isinstance(stored, str) or not stored:
        return None
    return hashlib.sha256((SDF_OBSERVE_VERSION + ":" + stored).encode("utf-8")).hexdigest()


def _mesh_digest(obj):
    hashed = hashlib.sha256()
    mesh = obj.data
    hashed.update(("v:%d:" % len(mesh.vertices)).encode("ascii"))
    for vertex in mesh.vertices:
        hashed.update(("%.7f,%.7f,%.7f;" % (vertex.co.x, vertex.co.y, vertex.co.z)).encode("ascii"))
    hashed.update(("f:%d:" % len(mesh.polygons)).encode("ascii"))
    for poly in mesh.polygons:
        hashed.update((",".join(str(index) for index in poly.vertices) + ";").encode("ascii"))
    return hashed.hexdigest()


def _reuse_allowed(obj, reuse):
    current = observation_identity(obj)
    _REUSE_STATS["sourceDigest"] = current["sourceDigest"]
    _REUSE_STATS["meshIdentity"] = current["meshIdentity"]
    recorded = {
        "sourceDigest": _REUSE_STATS.get("recordedSourceDigest") or current["sourceDigest"],
        "meshIdentity": current["meshIdentity"],
        "capabilityVersion": SDF_OBSERVE_VERSION
    }
    compared = compare_observation_identity(recorded, current, require=REQUIRED_OBSERVATION_IDENTITIES)
    _REUSE_STATS["identityState"] = compared["state"]
    return bool(reuse) and compared["applicable"] is True


def _source_observation(obj, key, factory, reuse):
    current = observation_identity(obj)
    if not reuse or current["sourceDigest"] is None or current["capabilityVersion"] is None:
        _REUSE_STATS["misses"] += 1
        compared = compare_observation_identity({}, current, require=["sourceDigest", "capabilityVersion"])
        _REUSE_STATS["identityState"] = compared["state"]
        return factory()
    bucket = _SOURCE_OBSERVATIONS.get(current["sourceDigest"])
    recorded = None if bucket is None else bucket.get("_identity")
    compared = compare_observation_identity(recorded or {}, current, require=["sourceDigest", "capabilityVersion"])
    _REUSE_STATS["identityState"] = compared["state"]
    if compared["state"] == "same" and key in bucket:
        _REUSE_STATS["hits"] += 1
        return bucket[key]
    _REUSE_STATS["misses"] += 1
    value = factory()
    stored = _SOURCE_OBSERVATIONS.setdefault(current["sourceDigest"], {"_identity": {
        "sourceDigest": current["sourceDigest"],
        "capabilityVersion": current["capabilityVersion"]
    }})
    stored[key] = value
    return value


def _mesh_observation(obj, key, factory, reuse):
    current = observation_identity(obj)
    compared = compare_observation_identity({}, current, require=REQUIRED_OBSERVATION_IDENTITIES)
    if not reuse or compared["state"] == "unknown":
        _REUSE_STATS["identityState"] = "unknown" if compared["state"] == "unknown" else _REUSE_STATS["identityState"]
        _REUSE_STATS["misses"] += 1
        return factory()
    bucket_key = current["sourceDigest"] + ":" + current["meshIdentity"]
    bucket = _MESH_OBSERVATIONS.get(bucket_key)
    recorded = None if bucket is None else bucket.get("_identity")
    compared = compare_observation_identity(recorded or {}, current, require=REQUIRED_OBSERVATION_IDENTITIES)
    _REUSE_STATS["identityState"] = compared["state"]
    if compared["state"] == "same" and key in bucket:
        _REUSE_STATS["hits"] += 1
        return bucket[key]
    _REUSE_STATS["misses"] += 1
    value = factory()
    stored = _MESH_OBSERVATIONS.setdefault(bucket_key, {"_identity": {
        "sourceDigest": current["sourceDigest"],
        "meshIdentity": current["meshIdentity"],
        "capabilityVersion": current["capabilityVersion"]
    }})
    stored[key] = value
    return value


def sample_sdf_zero_set(field, low, high, samples=COVERAGE_GRID_SAMPLES, max_points=COVERAGE_MAX_SAMPLES):
    """Sample the field zero-set on an independent grid, not from mesh vertices."""
    if np is None:
        raise ValueError("BLENDER_NUMPY_REQUIRED")
    low = np.asarray(low, dtype=float)
    high = np.asarray(high, dtype=float)
    samples = int(samples)
    if low.shape != (3,) or high.shape != (3,) or not (high > low).all() or not 8 <= samples <= 96:
        raise ValueError("BLENDER_SDF_INVALID")
    extent = float((high - low).max())
    step = extent / (samples - 1)
    shape = np.maximum(np.ceil((high - low) / step - 1e-9).astype(int) + 1, 3)
    grid, _ = _sample_grid(field, low, shape, step)
    hits = []
    for axis in range(3):
        first, second = [slice(None)] * 3, [slice(None)] * 3
        first[axis], second[axis] = slice(0, -1), slice(1, None)
        left, right = grid[tuple(first)], grid[tuple(second)]
        crossing = (left < 0) != (right < 0)
        index = np.argwhere(crossing)
        if not len(index):
            continue
        va, vb = left[crossing], right[crossing]
        denom = np.where(np.abs(vb - va) < 1e-12, 1.0, va - vb)
        t = np.clip(va / denom, 0.0, 1.0)
        points = low + index * step
        points[:, axis] += t * step
        hits.append(points)
    if not hits:
        return np.zeros((0, 3)), step
    points = np.concatenate(hits)
    if len(points) > max_points:
        stride = int(math.ceil(len(points) / max_points))
        points = points[::stride]
    eps = max(step * 0.02, 1e-5)
    points = _project_to_field(field, points, step * 0.5, eps, steps=3)
    return points, step


def _cluster_missed_regions(points, distances, bin_size, limit=8):
    if not len(points):
        return []
    bins = {}
    scale = max(float(bin_size), 1e-6)
    keys = np.round(points / scale).astype(int)
    for point, distance, key in zip(points, distances, keys):
        bins.setdefault(tuple(int(v) for v in key.tolist()), []).append((point, float(distance)))
    regions = []
    for items in sorted(bins.values(), key=lambda group: -len(group))[:limit]:
        cloud = np.stack([item[0] for item in items])
        center = cloud.mean(0)
        radius = float(_norm(cloud - center).max()) if len(cloud) > 1 else 0.0
        regions.append({
            "center": [round(float(value), 6) for value in center],
            "radius": round(radius, 6),
            "samples": len(items),
            "missMax": round(max(item[1] for item in items), 6)
        })
    return regions


def measure_surface_coverage(obj, tolerance=None, samples=None, reuse=False):
    """Measure source-field to mesh coverage from independently sampled zero-set points."""
    spec, field = sdf_source_field(obj)
    report = field_mesh_report(obj) or {}
    low, high = (np.asarray(value, dtype=float) for value in _sdf_bounds(spec["primitives"], pad=0.05, ribbed_scene=_ribbed_scene(spec["primitives"])))
    cell = float(report.get("cellSize") or 0.02)
    if tolerance is None:
        stored = spec.get("tolerance")
        tolerance = float(stored) if isinstance(stored, (int, float)) and stored > 0 else cell
    tolerance = float(tolerance)
    if not math.isfinite(tolerance) or tolerance <= 0:
        raise ValueError("BLENDER_GEOMETRY_ARGS_INVALID")
    grid_samples = int(samples or max(32, min(COVERAGE_GRID_SAMPLES, int(obj.get("nyaninjaMeshingResolution", 24)))))
    cache_key = "coverage:%s:%s" % (round(tolerance, 6), grid_samples)
    current = observation_identity(obj)
    bucket = _MESH_OBSERVATIONS.get((current["sourceDigest"] or "") + ":" + (current["meshIdentity"] or ""))
    compared = compare_observation_identity((bucket or {}).get("_identity") or {}, current, require=REQUIRED_OBSERVATION_IDENTITIES)
    if reuse and compared["state"] == "same" and isinstance((bucket or {}).get(cache_key), dict):
        _REUSE_STATS["hits"] += 1
        _REUSE_STATS["identityState"] = "same"
        return bucket[cache_key]
    if reuse:
        _REUSE_STATS["identityState"] = compared["state"]
    points, step = _source_observation(
        obj,
        "zero-set:coverage:%s" % grid_samples,
        lambda: sample_sdf_zero_set(field, low, high, samples=grid_samples),
        reuse
    )
    tree, _ = _world_bvh(obj)
    distances = np.empty(len(points), dtype=float)
    for index, point in enumerate(points):
        hit = tree.find_nearest(Vector(point.tolist()))
        distances[index] = float(hit[3]) if hit and hit[3] is not None else math.inf
    missed = distances > tolerance
    missed_points = points[missed]
    missed_distances = distances[missed]
    finite = distances[np.isfinite(distances)]
    coverage = {
        "percent": None if not len(distances) else round(100.0 * float((~missed).mean()), 3),
        "missMean": None if not len(finite) else round(float(finite.mean()), 6),
        "missP95": None if not len(finite) else round(float(np.percentile(finite, 95)), 6),
        "missMax": None if not len(finite) else round(float(finite.max()), 6),
        "samples": int(len(points)),
        "missedSamples": int(missed.sum()),
        "tolerance": round(tolerance, 6),
        "sampleStep": round(float(step), 6),
        "independentOfMeshVertices": True,
        "missedRegions": _cluster_missed_regions(missed_points, missed_distances, max(tolerance * 4.0, step * 2.0))
    }
    if reuse and current["sourceDigest"] and current["meshIdentity"]:
        stored = _MESH_OBSERVATIONS.setdefault(current["sourceDigest"] + ":" + current["meshIdentity"], {"_identity": {
            "sourceDigest": current["sourceDigest"],
            "meshIdentity": current["meshIdentity"],
            "capabilityVersion": current["capabilityVersion"]
        }})
        stored[cache_key] = coverage
    _remember_mesh_snapshot(obj)
    return coverage


def _mesh_inside_mask(tree, points):
    direction = Vector((1.0, 0.013, 0.007)).normalized()
    inside = np.zeros(len(points), dtype=bool)
    for index, point in enumerate(points):
        start = Vector(point.tolist())
        hits = 0
        for _ in range(24):
            hit = tree.ray_cast(start, direction)
            if not hit or hit[0] is None:
                break
            hits += 1
            start = hit[0] + direction * 1e-5
        inside[index] = hits % 2 == 1
    return inside


def _sample_bounds_grid(low, high, samples):
    low = np.asarray(low, dtype=float)
    high = np.asarray(high, dtype=float)
    extent = float((high - low).max())
    step = extent / (samples - 1)
    shape = np.maximum(np.ceil((high - low) / step - 1e-9).astype(int) + 1, 3)
    axes = [low[i] + np.arange(shape[i]) * step for i in range(3)]
    points = np.stack(np.meshgrid(*axes, indexing="ij"), -1).reshape(-1, 3)
    return points, step


def _field_wall_thickness(field, points, values, step):
    inside = np.flatnonzero(values < -step * 0.15)
    if not len(inside):
        return None, None
    chosen = inside[::max(1, len(inside) // 400)]
    sample = points[chosen]
    eps = max(step * 0.05, 1e-4)
    grad = _field_gradient(field, sample, eps)
    normals = grad / np.maximum(_norm(grad), 1e-12)[:, None]
    thickness = []
    step_size = step * 0.35
    for sign in (1.0, -1.0):
        probes = sample.copy()
        travelled = np.zeros(len(sample))
        active = np.ones(len(sample), dtype=bool)
        for _ in range(24):
            if not np.any(active):
                break
            probes[active] = probes[active] + normals[active] * (sign * step_size)
            travelled[active] += step_size
            values_now = np.asarray(field(probes[active]), dtype=float)
            done = values_now >= 0
            active_index = np.flatnonzero(active)
            active[active_index[done]] = False
        if sign > 0:
            spans = travelled.copy()
        else:
            spans = spans + travelled
    thickness = [float(span) for span in spans if span > 0]
    if not thickness:
        half = float((-values[values < 0]).max()) if (values < 0).any() else None
        return (None if half is None else round(2.0 * half, 6)), None
    arr = np.asarray(thickness, dtype=float)
    return round(float(np.percentile(arr, 10)), 6), round(float(np.median(arr)), 6)


def _mesh_wall_thickness(obj):
    tree, _ = _world_bvh(obj)
    _, world, normals, _ = _world_mesh_arrays(obj)
    hits = []
    for poly in obj.data.polygons:
        center = world[list(poly.vertices)].mean(0)
        normal = normals[list(poly.vertices)].mean(0)
        length = float(np.linalg.norm(normal))
        if length <= 1e-9:
            continue
        direction = Vector((-(normal / length)).tolist())
        start = Vector(center.tolist()) + direction * 1e-4
        hit = tree.ray_cast(start, direction)
        if hit and hit[3] is not None and hit[3] > 1e-4:
            hits.append(float(hit[3]))
    if not hits:
        return None, None
    arr = np.asarray(hits, dtype=float)
    return round(float(np.percentile(arr, 10)), 6), round(float(np.median(arr)), 6)


def _mesh_edge_stats(obj):
    _, world, _, _ = _world_mesh_arrays(obj)
    lengths = [float(np.linalg.norm(world[edge.vertices[0]] - world[edge.vertices[1]])) for edge in obj.data.edges]
    if not lengths:
        return None, None, None
    arr = np.asarray(lengths, dtype=float)
    return round(float(arr.mean()), 6), round(float(np.percentile(arr, 95)), 6), round(float(arr.max()), 6)


def _mesh_sharp_edges(obj, threshold=0.6):
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.normal_update()
    sharp = 0
    total = 0
    for edge in bm.edges:
        if len(edge.link_faces) != 2:
            continue
        total += 1
        if edge.calc_face_angle() >= threshold:
            sharp += 1
    bm.free()
    return sharp, total


def _field_sharp_samples(field, points, step):
    if not len(points):
        return 0
    eps = max(step * 0.05, 1e-4)
    sample = points[::max(1, len(points) // 1500)]
    grad = _field_gradient(field, sample, eps)
    normals = grad / np.maximum(_norm(grad), 1e-12)[:, None]
    helper = np.tile(np.array([0.0, 0.0, 1.0]), (len(sample), 1))
    tangent = np.cross(normals, helper)
    swap = _norm(tangent) < 1e-6
    if swap.any():
        tangent[swap] = np.cross(normals[swap], np.array([0.0, 1.0, 0.0]))
    tangent /= np.maximum(_norm(tangent), 1e-12)[:, None]
    bitangent = np.cross(normals, tangent)
    sharp = np.zeros(len(sample), dtype=bool)
    for direction in (tangent, -tangent, bitangent, -bitangent):
        neighbor = _project_to_field(field, sample + direction * (step * 0.6), step * 0.5, eps, steps=2)
        neighbor_grad = _field_gradient(field, neighbor, eps)
        neighbor_normals = neighbor_grad / np.maximum(_norm(neighbor_grad), 1e-12)[:, None]
        dots = np.clip((normals * neighbor_normals).sum(1), -1.0, 1.0)
        sharp |= dots < math.cos(0.6)
    return int(sharp.sum())


def _field_solid_volume(field, low, high, feature_size=None):
    """Integrate the source solid on a grid fine enough for the measured feature size."""
    low = np.asarray(low, dtype=float)
    high = np.asarray(high, dtype=float)
    extent = float((high - low).max())
    feature = float(feature_size) if isinstance(feature_size, (int, float)) and feature_size > 0 else extent / 48.0
    # Thin walls are missed when the voxel is coarser than about one third of the wall.
    step_target = max(extent / 96.0, min(feature / 4.0, extent / 64.0))
    samples = int(min(96, max(48, math.ceil(extent / max(step_target, 1e-6)) + 1)))
    points, step = _sample_bounds_grid(low, high, samples)
    inside = field(points) < 0
    return float(inside.sum()) * (step ** 3), step, samples


def _mesh_triangles(obj):
    local, _, _, _ = _world_mesh_arrays(obj)
    tris = []
    for poly in obj.data.polygons:
        ids = list(poly.vertices)
        for index in range(1, len(ids) - 1):
            tris.append((ids[0], ids[index], ids[index + 1]))
    return local, np.asarray(tris, dtype=np.int64) if tris else np.zeros((0, 3), np.int64)


def _vertex_allocation(obj):
    sharp_edges, _ = _mesh_sharp_edges(obj)
    sharp_vertices = set()
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.normal_update()
    for edge in bm.edges:
        if len(edge.link_faces) == 2 and edge.calc_face_angle() >= 0.6:
            sharp_vertices.update(vertex.index for vertex in edge.verts)
    bm.free()
    _, _, _, _ = _world_mesh_arrays(obj)
    thickness_hits = 0
    tree, _ = _world_bvh(obj)
    _, world, normals, _ = _world_mesh_arrays(obj)
    thin_vertices = set()
    for poly in obj.data.polygons:
        center = world[list(poly.vertices)].mean(0)
        normal = normals[list(poly.vertices)].mean(0)
        length = float(np.linalg.norm(normal))
        if length <= 1e-9:
            continue
        direction = Vector((-(normal / length)).tolist())
        hit = tree.ray_cast(Vector(center.tolist()) + direction * 1e-4, direction)
        if hit and hit[3] is not None and hit[3] < 0.08:
            thickness_hits += 1
            thin_vertices.update(poly.vertices)
    total = len(obj.data.vertices)
    sharp = len(sharp_vertices)
    thin = len(thin_vertices - sharp_vertices)
    return {
        "vertices": total,
        "sharpEdgeVertices": sharp,
        "thinWallVertices": thin,
        "otherVertices": max(0, total - sharp - thin),
        "sharpEdges": sharp_edges,
        "thinWallFaces": thickness_hits
    }


def _write_collapsed_mesh(obj, vertices, tris):
    mesh = obj.data
    mesh.clear_geometry()
    mesh.from_pydata(vertices.tolist(), [], tris.tolist())
    mesh.update()


def _coarsen_while_preserved(obj, budget):
    """Drop surplus vertices only while coverage and feature checks still pass."""
    report = measure_feature_report(obj, reuse=True)
    coverage = measure_surface_coverage(obj, reuse=True)
    if report.get("preserved") is not True or (coverage.get("percent") or 0) < 95:
        return report
    floor = 256
    while len(obj.data.vertices) > floor:
        target = max(floor, int(len(obj.data.vertices) * 0.7))
        if target >= len(obj.data.vertices) - 8:
            break
        vertices, tris = _mesh_triangles(obj)
        if not len(tris):
            break
        collapsed, collapsed_tris = _collapse_flat_edges(vertices, tris, 0.0008, target=target)
        if len(collapsed) >= len(obj.data.vertices) * 0.95:
            break
        backup = obj.data.copy()
        _write_collapsed_mesh(obj, collapsed, collapsed_tris)
        next_report = measure_feature_report(obj, reuse=True)
        next_coverage = measure_surface_coverage(obj, reuse=True)
        if (next_report.get("preserved") is True and (next_coverage.get("percent") or 0) >= 95
                and len(obj.data.vertices) <= budget):
            bpy.data.meshes.remove(backup)
            report = next_report
            continue
        stale = obj.data
        obj.data = backup
        bpy.data.meshes.remove(stale)
        break
    return report


def _face_center_normals(obj, limit=2000):
    _, world, normals, _ = _world_mesh_arrays(obj)
    centers = []
    face_normals = []
    for poly in obj.data.polygons:
        ids = list(poly.vertices)
        centers.append(world[ids].mean(0))
        normal = normals[ids].mean(0)
        length = float(np.linalg.norm(normal))
        face_normals.append(normal / length if length > 1e-12 else normal)
    if not centers:
        return np.zeros((0, 3)), np.zeros((0, 3))
    centers = np.asarray(centers, dtype=float)
    face_normals = np.asarray(face_normals, dtype=float)
    step = max(1, len(centers) // limit)
    return centers[::step], face_normals[::step]


def _mesh_sharp_midpoints(obj, threshold=0.6):
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.transform(obj.matrix_world)
    bm.normal_update()
    points = []
    for edge in bm.edges:
        if len(edge.link_faces) == 2 and edge.calc_face_angle() >= threshold:
            points.append(((edge.verts[0].co + edge.verts[1].co) * 0.5)[:])
    bm.free()
    return np.asarray(points, dtype=float) if points else np.zeros((0, 3))


def _mesh_face_curvature(obj, centers):
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.transform(obj.matrix_world)
    bm.normal_update()
    bm.faces.ensure_lookup_table()
    values = []
    step = max(1, len(bm.faces) // max(len(centers), 1))
    sampled = [bm.faces[index] for index in range(0, len(bm.faces), step)][:len(centers)]
    for face in sampled:
        accum = 0.0
        count = 0
        for edge in face.edges:
            if len(edge.link_faces) != 2:
                continue
            other = edge.link_faces[0] if edge.link_faces[1] == face else edge.link_faces[1]
            angle = face.normal.angle(other.normal, 0.0)
            length = max(edge.calc_length(), 1e-6)
            accum += angle / length
            count += 1
        values.append(accum / count if count else 0.0)
    bm.free()
    return np.asarray(values, dtype=float) if values else np.zeros(len(centers))


def measure_surface_agreement(obj, coverage=None, deviation=None, reuse=False):
    """Independent local checks. Coverage or a small global p95 is not enough."""
    spec, field = sdf_source_field(obj)
    report = field_mesh_report(obj) or {}
    coverage = coverage or measure_surface_coverage(obj, reuse=reuse)
    deviation = deviation or measure_mesh_to_field_deviation(obj) or {"p95": None, "max": None}
    impact = observation_impact(obj)
    topology = analyze_topology(obj)
    if reuse and impact.get("state") == "same" and _MESH_SNAPSHOT.get("centers") is not None and _MESH_SNAPSHOT.get("normals") is not None:
        centers, face_normals = _MESH_SNAPSHOT["centers"], _MESH_SNAPSHOT["normals"]
        _REUSE_STATS["hits"] += 1
    else:
        centers, face_normals = _face_center_normals(obj)
        if reuse and impact.get("state") == "local" and _MESH_SNAPSHOT.get("normals") is not None and len(_MESH_SNAPSHOT["normals"]) == len(face_normals):
            previous = np.asarray(_MESH_SNAPSHOT["normals"], dtype=float)
            faces = _MESH_SNAPSHOT.get("faces") or []
            moved = set()
            vertices, current_faces = _mesh_arrays_for_impact(obj)
            previous_vertices = _MESH_SNAPSHOT.get("vertices") or []
            if previous_vertices and len(previous_vertices) == len(vertices) and current_faces == faces:
                moved = {index for index, (before, after) in enumerate(zip(previous_vertices, vertices)) if before != after}
                step = max(1, len(current_faces) // max(len(face_normals), 1))
                sampled_faces = current_faces[::step][:len(face_normals)]
                for index, face in enumerate(sampled_faces):
                    if not any(vertex in moved for vertex in face):
                        face_normals[index] = previous[index]
                        centers[index] = _MESH_SNAPSHOT["centers"][index]
                _REUSE_STATS["hits"] += 1
            else:
                impact = {"state": "unknown", "reason": "IMPACT_REGION_UNKNOWN", "fallback": "full", "changedFaces": None}
                _REUSE_STATS["impact"] = impact
        elif reuse and impact.get("state") == "unknown":
            impact["fallback"] = "full"
    feature = None
    primitives = spec["primitives"]
    if primitives:
        feature = min(_sdf_feature_radius(item) for item in primitives)
    cell = float(report.get("cellSize") or coverage.get("sampleStep") or 0.02)
    distance_limit = max(0.0025, min((feature or cell) * 0.02, cell * 0.2))
    max_limit = distance_limit * 2.0
    if not len(centers):
        normal_p95 = None
        curvature_p95 = None
        field_sharp = 0
    else:
        extent = float((centers.max(0) - centers.min(0)).max())
        eps = max(extent * 0.001, 1e-5)
        grad = _field_gradient(field, centers, eps)
        field_normals = grad / np.maximum(_norm(grad), 1e-12)[:, None]
        normal_dev = 1.0 - np.clip((face_normals * field_normals).sum(1), -1.0, 1.0)
        normal_p95 = float(np.percentile(normal_dev, 95))
        helper = np.tile(np.array([0.0, 0.0, 1.0]), (len(centers), 1))
        tangent = np.cross(field_normals, helper)
        swap = _norm(tangent) < 1e-6
        if swap.any():
            tangent[swap] = np.cross(field_normals[swap], np.array([0.0, 1.0, 0.0]))
        tangent /= np.maximum(_norm(tangent), 1e-12)[:, None]
        tangent_step = max(eps * 8.0, 0.004)
        neighbor = _project_to_field(field, centers + tangent * tangent_step, tangent_step, eps, steps=2)
        neighbor_grad = _field_gradient(field, neighbor, eps)
        neighbor_normals = neighbor_grad / np.maximum(_norm(neighbor_grad), 1e-12)[:, None]
        field_curv = _norm(neighbor_normals - field_normals) / tangent_step
        mesh_curv = _mesh_face_curvature(obj, centers)
        count = min(len(field_curv), len(mesh_curv))
        if count:
            delta = np.abs(mesh_curv[:count] - field_curv[:count])
            smooth = field_curv[:count] < 8.0
            curvature_p95 = float(np.percentile(delta[smooth] if smooth.any() else delta, 95))
        else:
            curvature_p95 = None
        low, high = (np.asarray(value, dtype=float) for value in _sdf_bounds(primitives, pad=0.05, ribbed_scene=_ribbed_scene(primitives)))
        zero_points, zero_step = _source_observation(
            obj, "zero-set:sharp:32",
            lambda: sample_sdf_zero_set(field, low, high, samples=32),
            reuse
        )
        field_sharp = _source_observation(
            obj, "field-sharp:32",
            lambda: _field_sharp_samples(field, zero_points, zero_step),
            reuse
        )
    sharp_limit = 0.35 if field_sharp >= 12 else 0.04
    mesh_sharp = _mesh_sharp_midpoints(obj)
    if field_sharp < 12:
        correspondence = 1.0
    elif not len(mesh_sharp) or not len(centers):
        correspondence = 0.0
    else:
        low, high = (np.asarray(value, dtype=float) for value in _sdf_bounds(primitives, pad=0.05, ribbed_scene=_ribbed_scene(primitives)))
        zero_points, zero_step = _source_observation(
            obj, "zero-set:sharp:32",
            lambda: sample_sdf_zero_set(field, low, high, samples=32),
            reuse
        )
        sample = zero_points[::max(1, len(zero_points) // 400)] if len(zero_points) else zero_points
        if not len(sample):
            correspondence = 0.0
        else:
            tree_points = mesh_sharp
            hits = 0
            limit = max(cell * 2.0, (feature or cell) * 0.75)
            for point in sample:
                delta = tree_points - point
                if float(np.sqrt((delta * delta).sum(1)).min()) <= limit:
                    hits += 1
            correspondence = hits / len(sample)
    mesh_to_field_p95 = deviation.get("p95")
    field_to_mesh_p95 = coverage.get("missP95")
    topology_ok = topology.get("closed") is True and topology.get("nonManifoldEdges") == 0 and topology.get("inconsistentNormalEdges") == 0
    distance_ok = (
        mesh_to_field_p95 is not None and field_to_mesh_p95 is not None
        and mesh_to_field_p95 <= distance_limit and field_to_mesh_p95 <= distance_limit
        and (deviation.get("max") is None or deviation.get("max") <= max_limit)
        and (coverage.get("missMax") is None or coverage.get("missMax") <= max_limit)
    )
    normal_ok = normal_p95 is not None and normal_p95 <= sharp_limit
    # Sharp source edges make discrete curvature estimates noisy; keep the
    # reported value, but gate curvature only on smooth source fields.
    curvature_ok = field_sharp >= 12 or curvature_p95 is None or curvature_p95 <= 3.0
    correspondence_ok = correspondence >= (0.35 if field_sharp >= 12 else 1.0)
    passed = bool(topology_ok and distance_ok and normal_ok and curvature_ok and correspondence_ok)
    return {
        "passed": passed,
        "normalP95": None if normal_p95 is None else round(normal_p95, 6),
        "curvatureP95": None if curvature_p95 is None else round(curvature_p95, 6),
        "featureCorrespondence": round(float(correspondence), 4),
        "meshToFieldP95": mesh_to_field_p95,
        "meshToFieldMax": deviation.get("max"),
        "fieldToMeshP95": field_to_mesh_p95,
        "fieldToMeshMax": coverage.get("missMax"),
        "distanceLimit": round(distance_limit, 6),
        "topologyOk": topology_ok,
        "impact": impact,
        "visualQuality": "not_run"
    }
    _remember_mesh_snapshot(obj, centers=centers, normals=face_normals)


def measure_feature_report(obj, reuse=False):
    """Compare stored source-field features with the current mesh."""
    current = observation_identity(obj)
    bucket = _MESH_OBSERVATIONS.get((current["sourceDigest"] or "") + ":" + (current["meshIdentity"] or ""))
    compared = compare_observation_identity((bucket or {}).get("_identity") or {}, current, require=REQUIRED_OBSERVATION_IDENTITIES)
    if reuse and compared["state"] == "same" and isinstance((bucket or {}).get("feature-report"), dict):
        _REUSE_STATS["hits"] += 1
        _REUSE_STATS["identityState"] = "same"
        return bucket["feature-report"]
    if reuse:
        _REUSE_STATS["identityState"] = compared["state"]
        observation_impact(obj)
    spec, field = sdf_source_field(obj)
    report = field_mesh_report(obj) or {}
    primitives = spec["primitives"]
    additive = [item for item in primitives if item.get("mode", "union") == "union"] or list(primitives)
    low, high = (np.asarray(value, dtype=float) for value in _sdf_bounds(additive, pad=0.0, ribbed_scene=_ribbed_scene(additive)))
    points, step = _sample_bounds_grid(low, high, 28)
    values = _source_observation(obj, "feature-grid:28", lambda: field(points), reuse)
    tree, _ = _world_bvh(obj)
    mesh_inside = _mesh_inside_mask(tree, points)
    field_inside = values < 0
    agreement = float((mesh_inside == field_inside).mean()) if len(points) else 0.0
    additive_field = lambda sample: evaluate_sdf_batch(sample, additive, 0.0)
    cavity = _source_observation(
        obj, "cavity-mask:28",
        lambda: (additive_field(points) < 0) & (values > 0),
        reuse
    )
    enclosed = int(cavity.sum())
    lost_cavity_samples = int((cavity & mesh_inside).sum())
    topology = analyze_topology(obj)
    mesh_volume = topology.get("signedVolume")
    field_min, field_med = _source_observation(
        obj, "field-thickness:28",
        lambda: _field_wall_thickness(field, points, values, step),
        reuse
    )
    field_volume, volume_step, volume_samples = _source_observation(
        obj, "field-volume",
        lambda: _field_solid_volume(
            field, low, high, field_min if field_min is not None else min(_sdf_feature_radius(item) for item in primitives)),
        reuse
    )
    volume_ratio = None if not field_volume or mesh_volume is None else round(abs(mesh_volume) / field_volume, 4)
    volume_mismatch = bool(
        mesh_volume is None or volume_ratio is None or volume_ratio < 0.8 or volume_ratio > 1.25
    )
    mesh_min, mesh_med = _mesh_wall_thickness(obj)
    mean_edge, p95_edge, max_edge = _mesh_edge_stats(obj)
    mesh_sharp, mesh_edges = _mesh_sharp_edges(obj)
    zero_points, zero_step = _source_observation(
        obj, "zero-set:feature-sharp:32",
        lambda: sample_sdf_zero_set(field, low - 0.05, high + 0.05, samples=32),
        reuse
    )
    field_sharp = _source_observation(
        obj, "field-sharp:feature:32",
        lambda: _field_sharp_samples(field, zero_points, zero_step),
        reuse
    )
    preserved_ratio = 1.0 if field_sharp == 0 else round(min(1.0, mesh_sharp / max(field_sharp, 1)), 4)
    cell = float(report.get("cellSize") or step)
    feature_size = field_min if field_min is not None else min(_sdf_feature_radius(item) for item in primitives)
    below_scale = bool(p95_edge is not None and feature_size is not None and p95_edge > max(feature_size * 4.0, cell * 3.0))
    lost_cavity = bool(enclosed > 0 and (lost_cavity_samples > max(4, enclosed * 0.2) or agreement < 0.9))
    lost_thin = bool(
        field_min is not None and field_min < cell * 4.0 and (
            mesh_min is None or mesh_min > field_min * 2.5
        )
    )
    lost_sharp = bool(field_sharp >= 12 and preserved_ratio < 0.25)
    lost = []
    if lost_cavity:
        lost.append("lost_cavity")
    if volume_mismatch:
        lost.append("volume_mismatch")
    if lost_thin:
        lost.append("lost_thin_wall")
    if lost_sharp:
        lost.append("lost_sharp_edges")
    if below_scale:
        lost.append("small_details_below_sampling")
    surface_agreement = measure_surface_agreement(obj, reuse=reuse)
    if surface_agreement.get("passed") is not True:
        lost.append("surface_agreement_failed")
    _remember_mesh_snapshot(obj)
    if reuse and current["sourceDigest"] and current["meshIdentity"]:
        stored = _MESH_OBSERVATIONS.setdefault(current["sourceDigest"] + ":" + current["meshIdentity"], {"_identity": {
            "sourceDigest": current["sourceDigest"],
            "meshIdentity": current["meshIdentity"],
            "capabilityVersion": current["capabilityVersion"]
        }})
        stored["feature-report"] = {
            "surfaceAgreement": surface_agreement,
            "cavities": {
                "fieldVolume": round(field_volume, 6),
                "meshVolume": mesh_volume,
                "volumeRatio": volume_ratio,
                "volumeStep": round(float(volume_step), 6),
                "volumeSamples": int(volume_samples),
                "volumeMismatch": volume_mismatch,
                "interiorAgreement": round(agreement, 4),
                "enclosedCavitySamples": enclosed,
                "lostCavitySamples": lost_cavity_samples,
                "lostCavity": lost_cavity
            },
            "thinWalls": {
                "fieldMinThickness": field_min,
                "fieldMedianThickness": field_med,
                "meshMinThickness": mesh_min,
                "meshMedianThickness": mesh_med,
                "lost": lost_thin
            },
            "sharpEdges": {
                "fieldSharpSamples": field_sharp,
                "meshSharpEdges": mesh_sharp,
                "meshEdges": mesh_edges,
                "preservedRatio": preserved_ratio,
                "lost": lost_sharp
            },
            "smallDetails": {
                "samplingScale": round(cell, 6),
                "fieldFeatureSize": None if feature_size is None else round(float(feature_size), 6),
                "meshMeanEdge": mean_edge,
                "meshP95Edge": p95_edge,
                "meshMaxEdge": max_edge,
                "belowScale": below_scale
            },
            "lostFeatures": lost,
            "preserved": len(lost) == 0,
            "visualQuality": "not_run"
        }
        return stored["feature-report"]
    return {
        "surfaceAgreement": surface_agreement,
        "cavities": {
            "fieldVolume": round(field_volume, 6),
            "meshVolume": mesh_volume,
            "volumeRatio": volume_ratio,
            "volumeStep": round(float(volume_step), 6),
            "volumeSamples": int(volume_samples),
            "volumeMismatch": volume_mismatch,
            "interiorAgreement": round(agreement, 4),
            "enclosedCavitySamples": enclosed,
            "lostCavitySamples": lost_cavity_samples,
            "lostCavity": lost_cavity
        },
        "thinWalls": {
            "fieldMinThickness": field_min,
            "fieldMedianThickness": field_med,
            "meshMinThickness": mesh_min,
            "meshMedianThickness": mesh_med,
            "lost": lost_thin
        },
        "sharpEdges": {
            "fieldSharpSamples": field_sharp,
            "meshSharpEdges": mesh_sharp,
            "meshEdges": mesh_edges,
            "preservedRatio": preserved_ratio,
            "lost": lost_sharp
        },
        "smallDetails": {
            "samplingScale": round(cell, 6),
            "fieldFeatureSize": None if feature_size is None else round(float(feature_size), 6),
            "meshMeanEdge": mean_edge,
            "meshP95Edge": p95_edge,
            "meshMaxEdge": max_edge,
            "belowScale": below_scale
        },
        "lostFeatures": lost,
        "preserved": len(lost) == 0,
        "visualQuality": "not_run"
    }


def measure_mesh_to_field_deviation(obj):
    spec, field = sdf_source_field(obj)
    _, world, _, _ = _world_mesh_arrays(obj)
    mesh = obj.data
    if not mesh.polygons:
        return None
    centers = []
    for poly in mesh.polygons:
        centers.append(world[list(poly.vertices)].mean(0))
    centers = np.asarray(centers, dtype=float)
    sample = centers[::max(1, len(centers) // 4000)]
    dist = _field_distance(field, sample, max(float((world.max(0) - world.min(0)).max()) * 0.001, 1e-5))
    return {
        "mean": round(float(dist.mean()), 6),
        "p95": round(float(np.percentile(dist, 95)), 6),
        "max": round(float(dist.max()), 6)
    }


def simplify_mesh(obj, ratio, max_deviation=None):
    """Reduce face count; restore the original mesh when deviation exceeds the limit."""
    if obj.data.shape_keys:
        raise ValueError("BLENDER_SIMPLIFY_SHAPE_KEYS_UNSUPPORTED")
    _, original_points = _world_bvh(obj)
    backup = obj.data.copy()
    before = len(obj.data.polygons)
    modifier = obj.modifiers.new("Simplify", "DECIMATE")
    modifier.ratio = ratio
    _select_only(obj)
    try:
        bpy.ops.object.modifier_apply(modifier=modifier.name)
    except RuntimeError:
        obj.modifiers.remove(modifier)
        bpy.data.meshes.remove(backup)
        raise ValueError("BLENDER_SIMPLIFY_FAILED")
    deviation = surface_deviation(original_points, obj)
    accepted = math.isfinite(deviation) and (max_deviation is None or deviation <= max_deviation)
    if accepted:
        bpy.data.meshes.remove(backup)
    else:
        reduced = obj.data
        obj.data = backup
        bpy.data.meshes.remove(reduced)
    return {"name": obj.name, "accepted": accepted, "facesBefore": before, "facesAfter": len(obj.data.polygons),
            "maxDeviation": round(deviation, 6) if math.isfinite(deviation) else None}


def deform_region(obj, center, radius, offset):
    """Move vertices inside a world-space sphere with smooth falloff."""
    center, offset = Vector(center), Vector(offset)
    to_world = obj.matrix_world
    to_local = to_world.inverted()
    moved = 0
    for vertex in obj.data.vertices:
        world = to_world @ vertex.co
        distance = (world - center).length
        if distance >= radius:
            continue
        t = 1.0 - distance / radius
        weight = t * t * (3.0 - 2.0 * t)
        vertex.co = to_local @ (world + offset * weight)
        moved += 1
    obj.data.update()
    return {"name": obj.name, "movedVertices": moved}


def region_weights(points, center, radius):
    """Smooth 0..1 influence of a world-space sphere or ellipsoid region."""
    radii = np.broadcast_to(np.asarray(radius, dtype=float), (3,))
    if not (radii > 0).all():
        raise ValueError("BLENDER_GEOMETRY_ARGS_INVALID")
    distance = _norm((np.asarray(points, dtype=float) - np.asarray(center, dtype=float)) / radii)
    t = np.clip(1.0 - distance, 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def _world_mesh_arrays(obj):
    mesh = obj.data
    co = np.empty(len(mesh.vertices) * 3)
    mesh.vertices.foreach_get("co", co)
    matrix = np.array(obj.matrix_world, dtype=float)
    world = co.reshape(-1, 3) @ matrix[:3, :3].T + matrix[:3, 3]
    # Accumulated in a fixed order so guarded reruns reproduce the same vertices.
    loops = np.empty(len(mesh.loops), dtype=np.int64)
    mesh.loops.foreach_get("vertex_index", loops)
    starts = np.empty(len(mesh.polygons), dtype=np.int64)
    mesh.polygons.foreach_get("loop_start", starts)
    totals = np.empty(len(mesh.polygons), dtype=np.int64)
    mesh.polygons.foreach_get("loop_total", totals)
    world_normals = np.zeros_like(world)
    if len(loops):
        face = np.repeat(np.arange(len(starts)), totals)
        index = np.arange(len(loops))
        nxt = np.where(index + 1 < starts[face] + totals[face], index + 1, starts[face])
        a, b = world[loops], world[loops[nxt]]
        newell = np.stack([(a[:, 1] - b[:, 1]) * (a[:, 2] + b[:, 2]), (a[:, 2] - b[:, 2]) * (a[:, 0] + b[:, 0]),
                           (a[:, 0] - b[:, 0]) * (a[:, 1] + b[:, 1])], 1)
        face_normals = np.add.reduceat(newell, starts, axis=0)
        np.add.at(world_normals, loops, face_normals[face])
    world_normals /= np.maximum(_norm(world_normals), 1e-12)[:, None]
    return co.reshape(-1, 3), world, world_normals, matrix


def _write_vertices(obj, coordinates):
    vertices = obj.data.vertices
    vertices.foreach_set("co", coordinates.ravel())
    # foreach_set alone leaves the cached bounding box stale.
    if len(vertices):
        vertices[0].co = vertices[0].co
    obj.data.update()
    bpy.context.view_layer.update()


def edit_region(obj, center, radius, transform):
    """Apply transform(points, normals, weights) -> points inside a world region only.

    Vertices outside the region keep their exact coordinates.
    """
    if np is None:
        raise ValueError("BLENDER_NUMPY_REQUIRED")
    if obj.data.shape_keys:
        raise ValueError("BLENDER_REGION_SHAPE_KEYS_UNSUPPORTED")
    bpy.context.view_layer.update()
    local, world, normals, matrix = _world_mesh_arrays(obj)
    weights = region_weights(world, center, radius)
    inside = np.flatnonzero(weights > 0)
    if not len(inside):
        return {"name": obj.name, "movedVertices": 0, "maxDisplacement": 0.0, "outsidePreserved": True}
    moved = np.asarray(transform(world[inside].copy(), normals[inside].copy(), weights[inside].copy()), dtype=float)
    if moved.shape != (len(inside), 3) or not np.isfinite(moved).all():
        raise ValueError("BLENDER_REGION_RESULT_INVALID")
    inverse = np.linalg.inv(matrix)
    updated = local.copy()
    updated[inside] = moved @ inverse[:3, :3].T + inverse[:3, 3]
    _write_vertices(obj, updated)
    displacement = _norm(moved - world[inside])
    return {"name": obj.name, "movedVertices": int((displacement > 1e-9).sum()),
            "maxDisplacement": round(float(displacement.max()), 6), "outsidePreserved": True}


def _outside_vertices_preserved(before, after, epsilon=1e-6):
    if len(before) == 0:
        return True
    if len(after) == 0 or not np.isfinite(before).all() or not np.isfinite(after).all():
        return False
    # Blender's KDTree uses single precision. Centering reduces loss of
    # precision, but ambiguous matches still need the original float64 test.
    from mathutils.kdtree import KDTree
    origin = after[0]
    centered = after - origin
    queries = before - origin
    if not np.isfinite(centered).all() or not np.isfinite(queries).all():
        return False
    # Exact coordinate matches are common and require no spatial query.
    exact = {tuple(point) for point in after}
    tree = KDTree(len(after))
    for index, point in enumerate(centered):
        tree.insert(tuple(point), index)
    tree.balance()
    for point, query in zip(before, queries):
        if tuple(point) in exact:
            continue
        _, index, _ = tree.find(tuple(query))
        if index is not None and float(np.linalg.norm(after[index] - point)) <= epsilon:
            continue
        # A float32 nearest neighbor can differ from the float64 nearest
        # neighbor, so never reject solely on the approximate search.
        if float(np.min(np.linalg.norm(after - point, axis=1))) > epsilon:
            return False
    return True


def refine_local(obj, tolerance, max_vertices, max_regions=4, center=None, radius=None):
    """Run local refinement on a private mesh; publish only after validation."""
    original = obj.data
    if original.shape_keys:
        raise ValueError("BLENDER_REGION_SHAPE_KEYS_UNSUPPORTED")
    original_name = original.name
    projection = projection_source_status(obj)
    field = sdf_source_field(obj)[1] if projection["applicable"] else None
    obj.data = original.copy()
    try:
        report = _refine_local_candidate(obj, tolerance, max_vertices, max_regions, center, radius, field=field)
        report["projectionSource"] = projection
    except BaseException:
        candidate = obj.data
        obj.data = original
        if candidate != original and candidate.users == 0:
            bpy.data.meshes.remove(candidate)
        raise
    if report["verticesAfter"] == report["verticesBefore"]:
        candidate = obj.data
        obj.data = original
        if candidate.users == 0:
            bpy.data.meshes.remove(candidate)
    elif original.users == 0 and not original.use_fake_user:
        bpy.data.meshes.remove(original)
        obj.data.name = original_name
    return report


def _refine_local_candidate(obj, tolerance, max_vertices, max_regions=4, center=None, radius=None, field=None):
    """Subdivide only regions whose edges are longer than the requested tolerance."""
    if np is None:
        raise ValueError("BLENDER_NUMPY_REQUIRED")
    if obj.data.shape_keys:
        raise ValueError("BLENDER_REGION_SHAPE_KEYS_UNSUPPORTED")
    tolerance = float(tolerance)
    max_vertices = int(max_vertices)
    if not math.isfinite(tolerance) or tolerance <= 0 or not 64 <= max_vertices <= FIELD_MESH_MAX_VERTICES:
        raise ValueError("BLENDER_GEOMETRY_ARGS_INVALID")
    scoped = center is not None or radius is not None
    if scoped:
        if center is None or radius is None:
            raise ValueError("BLENDER_GEOMETRY_ARGS_INVALID")
        center = [float(value) for value in center]
        radius = float(radius)
        if len(center) != 3 or not all(math.isfinite(value) for value in center) or not math.isfinite(radius) or radius <= 0:
            raise ValueError("BLENDER_GEOMETRY_ARGS_INVALID")
    bpy.context.view_layer.update()
    _, world, _, _ = _world_mesh_arrays(obj)
    vertices_before = len(obj.data.vertices)
    faces_before = len(obj.data.polygons)
    scope_mask = region_weights(world, center, radius) > 0 if scoped else np.ones(len(world), dtype=bool)
    outside_before = world[~scope_mask].copy()
    candidates = []
    for edge in obj.data.edges:
        left, right = edge.vertices
        if scoped and not (scope_mask[left] and scope_mask[right]):
            continue
        length = float(np.linalg.norm(world[left] - world[right]))
        if length > tolerance:
            candidates.append((length, (world[left] + world[right]) * 0.5))
    candidates.sort(key=lambda item: item[0], reverse=True)
    regions = []
    for length, midpoint in candidates:
        if len(regions) >= max_regions:
            break
        if any(float(np.linalg.norm(midpoint - np.asarray(region["center"]))) <= region["radius"] for region in regions):
            continue
        region_radius = max(length * 1.5, tolerance * 2.0)
        if scoped:
            region_radius = min(region_radius, radius)
        regions.append({
            "center": [round(float(value), 6) for value in midpoint],
            "radius": round(region_radius, 6),
            "longestEdge": round(length, 6)
        })
    refined = []
    budget_reached = vertices_before >= max_vertices
    for region in regions:
        if len(obj.data.vertices) >= max_vertices:
            budget_reached = True
            break
        _, current, _, _ = _world_mesh_arrays(obj)
        inside = region_weights(current, region["center"], region["radius"]) > 0
        if scoped:
            inside = inside & (region_weights(current, center, radius) > 0)
        edges = sum(1 for edge in obj.data.edges if inside[edge.vertices[0]] and inside[edge.vertices[1]])
        filled_faces = sum(1 for poly in obj.data.polygons if len(poly.vertices) > 3 and all(inside[index] for index in poly.vertices))
        if len(obj.data.vertices) + edges + filled_faces > max_vertices:
            budget_reached = True
            continue
        backup = obj.data.copy()
        result = refine_region(obj, region["center"], region["radius"], 1, scope_center=center if scoped else None, scope_radius=radius if scoped else None, field=field)
        if len(obj.data.vertices) > max_vertices:
            refined_mesh = obj.data
            obj.data = backup
            bpy.data.meshes.remove(refined_mesh)
            budget_reached = True
            continue
        bpy.data.meshes.remove(backup)
        refined.append({**region, "refinedEdges": result["refinedEdges"], "verticesAfter": result["verticesAfter"], "projectedVertices": result.get("projectedVertices", 0)})
    vertices_after = len(obj.data.vertices)
    faces_after = len(obj.data.polygons)
    _, after_world, _, _ = _world_mesh_arrays(obj)
    outside_preserved = _outside_vertices_preserved(outside_before, after_world)
    if scoped:
        after_outside = after_world[region_weights(after_world, center, radius) <= 0]
        outside_preserved = outside_preserved and len(after_outside) == len(outside_before)
    if not outside_preserved:
        raise ValueError("BLENDER_REFINEMENT_PRESERVATION_FAILED")
    longest_after = 0.0
    longest_scoped_after = 0.0
    insufficient_after = 0
    after_scope = region_weights(after_world, center, radius) > 0 if scoped else np.ones(len(after_world), dtype=bool)
    for edge in obj.data.edges:
        left, right = edge.vertices
        length = float(np.linalg.norm(after_world[left] - after_world[right]))
        longest_after = max(longest_after, length)
        if after_scope[left] and after_scope[right]:
            longest_scoped_after = max(longest_scoped_after, length)
            insufficient_after += int(length > tolerance)
    report = {
        "name": obj.name,
        "verticesBefore": vertices_before,
        "verticesAfter": vertices_after,
        "facesBefore": faces_before,
        "facesAfter": faces_after,
        "regions": refined,
        "insufficientEdges": len(candidates),
        "outsidePreserved": True,
        "outsideVertices": int(len(outside_before)),
        "tradeoff": {
            "tolerance": tolerance,
            "maxVertices": max_vertices,
            "growth": round(vertices_after / max(vertices_before, 1), 4),
            "estimatedExportBytesBefore": vertices_before * 32 + faces_before * 16,
            "estimatedExportBytesAfter": vertices_after * 32 + faces_after * 16,
            "budgetReached": budget_reached or vertices_after >= max_vertices,
            "precision": "edge length above tolerance",
            "vertices": vertices_after,
            "longestEdgeAfter": round(longest_after, 6),
            "longestScopedEdgeAfter": round(longest_scoped_after, 6),
            "insufficientScopedEdgesAfter": insufficient_after,
            "visualQuality": "not_run"
        }
    }
    if scoped:
        report["region"] = {"center": [round(value, 6) for value in center], "radius": round(radius, 6)}
    return report


def _project_new_region_vertices(obj, fresh, field, center, radius, scope_center, scope_radius):
    """Project new vertices only, accepting finite, locally improving placements."""
    if not fresh:
        return 0
    matrix = obj.matrix_world.copy()
    inverse = matrix.inverted()
    points = np.asarray([tuple(matrix @ v.co) for v in fresh], dtype=float)
    eps = max(1e-6, radius * 1e-4)
    moved = _project_to_field(field, points, radius * 0.1, eps)
    before = np.abs(field(points))
    after = np.abs(field(moved))
    gradients = _norm(_field_gradient(field, moved, eps))
    valid = np.isfinite(moved).all(axis=1) & np.isfinite(before) & np.isfinite(after) & np.isfinite(gradients)
    valid &= (gradients > 1e-6) & (after < before) & (region_weights(moved, center, radius) > 0)
    if scope_center is not None:
        valid &= region_weights(moved, scope_center, scope_radius) > 0
    count = 0
    for i, vertex in enumerate(fresh):
        if not valid[i]:
            continue
        old = vertex.co.copy()
        faces = list(vertex.link_faces)
        normals = [face.normal.copy() for face in faces]
        vertex.co = inverse @ Vector(moved[i])
        for face in faces:
            face.normal_update()
        if any(face.calc_area() <= 1e-12 or face.normal.dot(normal) <= 0 for face, normal in zip(faces, normals)):
            vertex.co = old
            for face in faces:
                face.normal_update()
        else:
            count += 1
    return count


def refine_region(obj, center, radius, cuts=1, scope_center=None, scope_radius=None, field=None):
    """Subdivide only edges that lie inside a world region."""
    if np is None:
        raise ValueError("BLENDER_NUMPY_REQUIRED")
    if obj.data.shape_keys:
        raise ValueError("BLENDER_REGION_SHAPE_KEYS_UNSUPPORTED")
    bpy.context.view_layer.update()
    _, world, _, _ = _world_mesh_arrays(obj)
    inside = region_weights(world, center, radius) > 0
    if scope_center is not None and scope_radius is not None:
        inside = inside & (region_weights(world, scope_center, scope_radius) > 0)
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.verts.ensure_lookup_table()
    edges = [e for e in bm.edges if inside[e.verts[0].index] and inside[e.verts[1].index]]
    before = len(bm.verts)
    if before + len(edges) * cuts * cuts > FIELD_MESH_MAX_VERTICES * 2:
        bm.free()
        raise ValueError("BLENDER_REGION_BUDGET_EXCEEDED")
    projected_count = 0
    if edges:
        existing = set(bm.verts)
        bmesh.ops.subdivide_edges(bm, edges=edges, cuts=cuts, use_grid_fill=True)
        if field is not None:
            bm.normal_update()
            fresh = [v for v in bm.verts if v not in existing]
            projected_count = _project_new_region_vertices(obj, fresh, field, center, radius, scope_center, scope_radius)
        bm.to_mesh(obj.data)
    bm.free()
    obj.data.update()
    return {"name": obj.name, "verticesBefore": before, "verticesAfter": len(obj.data.vertices), "refinedEdges": len(edges), "projectedVertices": projected_count}


def shape_region(obj, center, radius, mode, amount=0.0, factor=None, frequency=8.0, octaves=3, seed=0, iterations=2):
    """General regional shaping: scale, inflate along normals, smooth or multiscale noise."""
    origin = np.asarray(center, dtype=float)
    if mode == "scale":
        scale = np.broadcast_to(np.asarray(factor if factor is not None else amount, dtype=float), (3,))
        return edit_region(obj, center, radius, lambda p, n, w: origin + (p - origin) * (1.0 + (scale - 1.0) * w[:, None]))
    if mode == "inflate":
        return edit_region(obj, center, radius, lambda p, n, w: p + n * (amount * w)[:, None])
    if mode == "noise":
        offset = Vector((seed * 17.13, seed * 31.7, seed * 7.91))

        def displace(p, n, w):
            values = np.array([noise.fractal(Vector(q) * frequency + offset, 1.0, 2.0, octaves) for q in p.tolist()])
            return p + n * (amount * w * values)[:, None]
        return edit_region(obj, center, radius, displace)
    if mode == "smooth":
        if obj.data.shape_keys:
            raise ValueError("BLENDER_REGION_SHAPE_KEYS_UNSUPPORTED")
        bpy.context.view_layer.update()
        local, world, _, matrix = _world_mesh_arrays(obj)
        weights = region_weights(world, center, radius)
        edges = np.empty(len(obj.data.edges) * 2, dtype=np.int64)
        obj.data.edges.foreach_get("vertices", edges)
        a, b = edges.reshape(-1, 2).T
        degree = np.bincount(np.concatenate([a, b]), minlength=len(world)).astype(float)
        current = world.copy()
        for _ in range(iterations):
            total = np.zeros_like(current)
            np.add.at(total, a, current[b])
            np.add.at(total, b, current[a])
            average = total / np.maximum(degree, 1.0)[:, None]
            step = (amount * weights)[:, None] * (degree > 0)[:, None]
            current = current + (average - current) * step
        inside = np.flatnonzero(weights > 0)
        inverse = np.linalg.inv(matrix)
        updated = local.copy()
        updated[inside] = current[inside] @ inverse[:3, :3].T + inverse[:3, 3]
        _write_vertices(obj, updated)
        displacement = _norm(current[inside] - world[inside]) if len(inside) else np.zeros(1)
        return {"name": obj.name, "movedVertices": int((displacement > 1e-9).sum()),
                "maxDisplacement": round(float(displacement.max()), 6), "outsidePreserved": True}
    raise ValueError("BLENDER_GEOMETRY_ARGS_INVALID")


def repair_mesh(obj, merge_distance=0.0001, fill_holes=True):
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=merge_distance)
    bmesh.ops.dissolve_degenerate(bm, edges=bm.edges, dist=merge_distance)
    loose = [v for v in bm.verts if not v.link_faces]
    if loose:
        bmesh.ops.delete(bm, geom=loose, context="VERTS")
    if fill_holes:
        boundary = [e for e in bm.edges if e.is_boundary]
        if boundary:
            bmesh.ops.holes_fill(bm, edges=boundary, sides=0)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(obj.data)
    bm.free()
    obj.data.update()
    return analyze_topology(obj)


def _fused_part_records(obj):
    raw = obj.get("fusedParts") if obj is not None else None
    if not isinstance(raw, str) or not raw:
        return []
    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError:
        return []
    return parsed if isinstance(parsed, list) else []


def _section_radius(world, center, direction, band):
    radii = []
    for point in world:
        offset = point - center
        along = offset.dot(direction)
        if abs(along) <= band:
            radii.append((offset - direction * along).length)
    return min(radii) if radii else None


def measure_fused_transitions(obj):
    """Measure neck pinch and join sharpness between fused named parts."""
    parts = []
    for item in _fused_part_records(obj):
        points = item.get("points") if isinstance(item, dict) else None
        if not isinstance(points, list) or not points or not isinstance(points[0], (list, tuple)) or len(points[0]) < 3:
            continue
        size = item.get("size") if isinstance(item.get("size"), list) and len(item.get("size")) == 3 else None
        thin = min(float(value) for value in size) / 2 if size else float((item.get("radii") or [0.12])[0])
        parts.append({
            "name": str(item.get("name") or item.get("semanticId") or "part")[:63],
            "center": Vector((float(points[0][0]), float(points[0][1]), float(points[0][2]))),
            "radius": max(0.02, thin)
        })
    if obj is None or obj.type != "MESH" or len(parts) < 2:
        return {
            "status": "not_run",
            "reason": "FUSED_PARTS_MISSING",
            "hardTransitions": [],
            "pairs": [],
            "minNeckRatio": None,
            "vertices": 0 if obj is None or obj.type != "MESH" else len(obj.data.vertices)
        }
    world = [obj.matrix_world @ vertex.co for vertex in obj.data.vertices]
    pairs = []
    hard = []
    for index, left in enumerate(parts):
        for right in parts[index + 1:]:
            axis = right["center"] - left["center"]
            span = axis.length
            if span < 0.05 or span > 0.95:
                continue
            midpoint = (left["center"] + right["center"]) * 0.5
            if any(
                other["name"] not in {left["name"], right["name"]}
                and (other["center"] - midpoint).length < min(left["radius"], right["radius"]) * 1.6
                for other in parts
            ):
                continue
            direction = axis / span
            band = max(span * 0.08, 0.02)
            samples = [
                _section_radius(world, left["center"] + direction * (span * t), direction, band)
                for t in (0.35, 0.5, 0.65)
            ]
            measured = [value for value in samples if value is not None]
            if not measured:
                continue
            neck = min(measured)
            neighbor = min(left["radius"], right["radius"])
            ratio = neck / neighbor if neighbor > 1e-6 else None
            pair = {
                "a": left["name"],
                "b": right["name"],
                "span": round(span, 4),
                "neckRadius": round(neck, 4),
                "neighborRadius": round(neighbor, 4),
                "neckRatio": None if ratio is None else round(ratio, 4),
                "midpoint": [round(value, 4) for value in (left["center"] + right["center"]) * 0.5]
            }
            pairs.append(pair)
            if ratio is not None and ratio < 0.75:
                hard.append({**pair, "reason": "NECK_PINCH"})
    ratios = [item["neckRatio"] for item in pairs if item.get("neckRatio") is not None]
    return {
        "status": "measured",
        "object": obj.name,
        "pairs": pairs,
        "hardTransitions": hard,
        "minNeckRatio": None if not ratios else min(ratios),
        "form": measure_form_definition(obj),
        "surfaceQuality": measure_sweep_surface_quality(obj),
        "branchSeparability": measure_branch_separability(obj),
        "vertices": len(obj.data.vertices),
        "visualQuality": "not_run",
        "appendageRoots": measure_appendage_roots(obj),
        "formHierarchy": measure_form_hierarchy(obj)
    }


def _sdf_source_primitives(obj):
    raw = obj.get("nyaninjaSdfSource") if obj is not None else None
    if not isinstance(raw, str) or not raw:
        return []
    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError:
        return []
    primitives = parsed.get("primitives") if isinstance(parsed, dict) else None
    return primitives if isinstance(primitives, list) else []


def _sdf_vertex_owners(obj, primitives):
    if np is None or not primitives:
        return None
    points = np.asarray([tuple(obj.matrix_world @ vertex.co) for vertex in obj.data.vertices], dtype=float)
    if len(points) == 0:
        return None
    distances = np.stack([np.abs(_sdf_primitive_batch(points, spec)) for spec in primitives], 1)
    return distances.argmin(1)


def _owned_section_radius(world, owners, owner, origin, axis, authored):
    axis = axis.normalized()
    band = max(0.016, authored * 0.35)
    reach = max(0.08, authored * 2.0)
    radii = []
    for point, current in zip(world, owners):
        if int(current) != owner:
            continue
        offset = point - origin
        along = offset.dot(axis)
        if abs(along) > band:
            continue
        radial = (offset - axis * along).length
        if 0.003 < radial <= reach:
            radii.append(radial)
    if len(radii) < 6:
        return None
    radii.sort()
    return radii[int(len(radii) * 0.75)]


def _join_neck_radius(world, owners, allowed_owners, start, end, authored):
    axis = end - start
    span = axis.length
    if span < 1e-4:
        return None
    direction = axis / span
    samples = []
    reach = max(0.08, authored * 2.4)
    band = max(0.016, authored * 0.4)
    for step in range(1, 7):
        origin = start + direction * (span * step / 7.0)
        radii = []
        for point, owner in zip(world, owners):
            if int(owner) not in allowed_owners:
                continue
            offset = point - origin
            along = offset.dot(direction)
            if abs(along) > band:
                continue
            radial = (offset - direction * along).length
            if 0.003 < radial <= reach:
                radii.append(radial)
        if len(radii) >= 6:
            radii.sort()
            samples.append(radii[int(len(radii) * 0.75)])
    return min(samples) if samples else None


def _junction_curvature(obj, origin, radius):
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.normal_update()
    mids = []
    for edge in bm.edges:
        if len(edge.link_faces) != 2:
            continue
        mid = obj.matrix_world @ ((edge.verts[0].co + edge.verts[1].co) * 0.5)
        mids.append((mid, edge.link_faces[0].normal.angle(edge.link_faces[1].normal)))
    bm.free()
    angles = [angle for mid, angle in mids if (mid - origin).length <= radius]
    if len(angles) < 4:
        return None
    angles.sort()
    return angles[int(len(angles) * 0.9)]


def measure_appendage_roots(obj):
    """Measure child section radius along arc length after the parent surface.

    Parent volume is excluded by SDF ownership. A usable station must also stay
    close to the authored child radius, so a mantle or fillet bulge is not read
    as a root flare. The join corridor records a neck, and junction curvature
    records a crease where the child leaves the parent.
    """
    if obj is None or obj.type != "MESH" or not obj.data.vertices:
        return {"status": "not_run", "reason": "ROOT_MESH_MISSING", "children": []}
    primitives = _sdf_source_primitives(obj)
    sweeps = [(index, spec) for index, spec in enumerate(primitives) if spec.get("kind") == "sweep" and spec.get("name") and isinstance(spec.get("points"), list) and len(spec.get("points")) >= 3]
    if len(sweeps) < 2:
        return {"status": "not_run", "reason": "ROOT_SPINES_MISSING", "children": []}
    owners = _sdf_vertex_owners(obj, primitives)
    if owners is None:
        return {"status": "not_run", "reason": "ROOT_OWNERS_MISSING", "children": []}
    parent_index, parent = sweeps[0]
    parent_spine = [Vector(point) for point in parent["points"]]
    parent_radius = max(float(value) for value in (parent.get("radii") or [0.12]))
    world = [obj.matrix_world @ vertex.co for vertex in obj.data.vertices]
    children = []
    for child_index, spec in sweeps[1:]:
        sampled = sample_sweep_curve(spec, samples=18)
        rows = []
        arc = 0.0
        previous = sampled[0]["position"]
        for sample in sampled:
            position = sample["position"]
            arc += (position - previous).length
            previous = position
            tangent, _, _ = _sweep_frame(sample)
            parent_dist = min((position - point).length for point in parent_spine)
            radius = _owned_section_radius(world, owners, child_index, position, tangent, sample["radius"])
            usable = (
                parent_dist >= parent_radius * 0.7
                and radius is not None
                and radius <= sample["radius"] * 1.45 + 0.02
            )
            rows.append({
                "arc": round(arc, 4),
                "authored": round(sample["radius"], 4),
                "measured": None if radius is None else round(radius, 4),
                "usable": usable,
                "position": position,
                "parentDist": parent_dist
            })
        usable = [row for row in rows if row["usable"]]
        if len(usable) < 4:
            children.append({"name": spec["name"], "status": "not_run", "reason": "ROOT_SECTION_MISSING"})
            continue
        root_window = usable[: max(2, len(usable) // 6)]
        shaft_window = usable[max(1, len(usable) // 3): max(2, (2 * len(usable)) // 3)]
        root = max(row["measured"] for row in root_window)
        shaft = sorted(row["measured"] for row in shaft_window)[len(shaft_window) // 2]
        authored_shaft = sorted(row["authored"] for row in shaft_window)[len(shaft_window) // 2]
        tip = usable[-1]["measured"]
        authored_tip = usable[-1]["authored"]
        first = usable[0]
        parent_center = parent_spine[min(1, len(parent_spine) - 1)]
        outward = first["position"] - parent_center
        if outward.length < 1e-5:
            outward = Vector((1.0, 0.0, 0.0))
        outward.normalize()
        join_start = parent_center + outward * (parent_radius * 0.82)
        connector_indices = {
            index for index, primitive in enumerate(primitives)
            if primitive.get("kind") != "sweep"
        }
        neck = _join_neck_radius(
            world,
            owners,
            {child_index, *connector_indices},
            join_start,
            first["position"],
            first["authored"]
        )
        if neck is None:
            children.append({"name": spec["name"], "status": "not_run", "reason": "ROOT_NECK_MISSING"})
            continue
        peak = max(range(len(usable)), key=lambda index: usable[index]["measured"] if index <= max(2, len(usable) // 5) else -1.0)
        steps = 0
        monotone = 0
        for left, right in zip(usable[peak:], usable[peak + 1:]):
            steps += 1
            if right["measured"] <= left["measured"] * 1.08:
                monotone += 1
        taper = 1.0 if steps == 0 else monotone / steps
        deviations = [abs(row["measured"] - row["authored"]) / max(row["authored"], 1e-4) for row in usable]
        deviations.append(abs(tip - authored_tip) / max(authored_tip, 1e-4))
        fidelity = 1.0 / (1.0 + sum(deviations) / len(deviations))
        sharp = _junction_curvature(obj, first["position"], max(0.07, shaft * 1.5))
        junction = 1.0 if sharp is None else sharp
        flare = root / shaft if shaft > 1e-6 else 0.0
        if authored_shaft > 1e-6 and shaft < authored_shaft * 0.85:
            flare *= shaft / (authored_shaft * 0.85)
        neck_ratio = neck / shaft if shaft > 1e-6 else 0.0
        score = flare + min(neck_ratio, 1.1) + taper + fidelity - junction
        children.append({
            "name": spec["name"],
            "status": "measured",
            "root": round(root, 4),
            "shaft": round(shaft, 4),
            "neck": round(neck, 4),
            "tip": round(tip, 4),
            "flareRatio": round(flare, 4),
            "neckRatio": round(neck_ratio, 4),
            "taperMonotonic": round(taper, 4),
            "sectionFidelity": round(fidelity, 4),
            "junctionCurvature": round(junction, 4),
            "score": round(score, 4),
            "profile": [
                {"arc": row["arc"], "authored": row["authored"], "measured": row["measured"], "usable": row["usable"]}
                for row in rows
            ]
        })
    measured = [item for item in children if item.get("status") == "measured"]
    complete = bool(children) and len(measured) == len(children)
    scores = [item["score"] for item in measured] if complete else []
    return {
        "status": "measured" if complete else ("partial" if measured else "not_run"),
        "object": obj.name,
        "parent": parent.get("name"),
        "children": children,
        "measuredChildren": len(measured),
        "totalChildren": len(children),
        "minScore": None if not scores else min(scores),
        "minFlareRatio": min(item["flareRatio"] for item in measured) if complete else None,
        "minNeckRatio": min(item["neckRatio"] for item in measured) if complete else None,
        "maxJunctionCurvature": max(item["junctionCurvature"] for item in measured) if complete else None,
        "visualQuality": "not_run"
    }


def measure_form_hierarchy(obj):
    """Measure whether one primary mass dominates volume and silhouette.

    Volume is the independent solid of each named sweep, so a fused neighbour
    cannot hide an oversized appendage. Silhouette share is the occupied
    projected area of that sweep from front, side and three-quarter views.
    The result is advisory: it is reported on the measurement receipt and does
    not block construction or delivery.
    """
    advisory = {"advisory": True, "blocksConstruction": False, "blocksDelivery": False}
    if obj is None or obj.type != "MESH" or not obj.data.vertices:
        return {"status": "not_run", "reason": "HIERARCHY_MESH_MISSING", **advisory}
    if np is None:
        return {"status": "not_run", "reason": "HIERARCHY_SAMPLER_MISSING", **advisory}
    primitives = _sdf_source_primitives(obj)
    sweeps = [spec for spec in primitives if spec.get("kind") == "sweep" and spec.get("name")]
    if len(sweeps) < 2:
        return {"status": "not_run", "reason": "HIERARCHY_PARTS_MISSING", **advisory}
    world = np.asarray([tuple(obj.matrix_world @ vertex.co) for vertex in obj.data.vertices], dtype=float)
    mins = world.min(0) - 0.02
    maxs = world.max(0) + 0.02
    steps = 40
    grid = np.stack(np.meshgrid(
        np.linspace(mins[0], maxs[0], steps),
        np.linspace(mins[1], maxs[1], steps),
        np.linspace(mins[2], maxs[2], steps),
        indexing="ij"
    ), -1).reshape(-1, 3)
    cell = float(np.prod((maxs - mins) / (steps - 1)))
    volumes = []
    for spec in sweeps:
        count = int((np.asarray(_sdf_primitive_batch(grid, spec)) < 0).sum())
        volumes.append({"name": spec["name"], "volume": round(count * cell, 5), "samples": count})
    volumes.sort(key=lambda item: item["volume"], reverse=True)
    primary = volumes[0]
    if primary["volume"] <= 0:
        return {"status": "not_run", "reason": "HIERARCHY_VOLUME_MISSING", "parts": volumes, **advisory}
    secondary = volumes[1:]
    secondary_volume = sum(item["volume"] for item in secondary)
    owners = _sdf_vertex_owners(obj, primitives)
    views = (
        np.asarray((0.0, -1.0, 0.25)),
        np.asarray((1.0, 0.0, 0.25)),
        np.asarray((1.0, -1.0, 0.45))
    )
    silhouette = []
    for view in views:
        view = view / np.linalg.norm(view)
        up = np.asarray((0.0, 0.0, 1.0))
        right = np.cross(view, up)
        if np.linalg.norm(right) < 1e-6:
            right = np.asarray((1.0, 0.0, 0.0))
        right = right / np.linalg.norm(right)
        up2 = np.cross(right, view)
        up2 = up2 / np.linalg.norm(up2)
        projected = np.stack((world @ right, world @ up2), 1)
        umin, vmin = projected.min(0)
        umax, vmax = projected.max(0)
        cells = {}
        for (u, v), owner in zip(projected, owners):
            iu = min(63, max(0, int((u - umin) / max(umax - umin, 1e-6) * 63)))
            iv = min(63, max(0, int((v - vmin) / max(vmax - vmin, 1e-6) * 63)))
            cells[(iu, iv)] = int(owner)
        counts = {}
        for owner in cells.values():
            name = primitives[owner].get("name") or primitives[owner].get("kind")
            counts[name] = counts.get(name, 0) + 1
        total = sum(counts.values()) or 1
        shares = {name: round(count / total, 4) for name, count in counts.items()}
        silhouette.append({
            "primaryShare": shares.get(primary["name"], 0.0),
            "largestSecondaryShare": max((share for name, share in shares.items() if name != primary["name"]), default=0.0),
            "shares": shares
        })
    min_primary_silhouette = min(item["primaryShare"] for item in silhouette)
    max_secondary_silhouette = max(item["largestSecondaryShare"] for item in silhouette)
    largest_secondary_volume = secondary[0]["volume"] if secondary else 0.0
    passed = (
        primary["volume"] > largest_secondary_volume
        and min_primary_silhouette >= max_secondary_silhouette
    )
    return {
        "status": "measured",
        "object": obj.name,
        "primary": primary["name"],
        "primaryVolume": primary["volume"],
        "secondaryVolume": round(secondary_volume, 5),
        "secondaryVolumeRatio": round(secondary_volume / primary["volume"], 4),
        "largestSecondaryVolumeRatio": round(largest_secondary_volume / primary["volume"], 4),
        "minPrimarySilhouette": round(min_primary_silhouette, 4),
        "maxSecondarySilhouette": round(max_secondary_silhouette, 4),
        "parts": volumes,
        "views": silhouette,
        "passed": passed,
        "advisory": True,
        "blocksConstruction": False,
        "blocksDelivery": False,
        "visualQuality": "not_run"
    }


def measure_sweep_surface_quality(obj):
    """Detect terrace creases and non-Lipschitz SDF gradients near the surface."""
    if obj is None or obj.type != "MESH" or not obj.data.polygons:
        return {"status": "not_run", "reason": "SURFACE_MESH_MISSING", "passed": False}
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.normal_update()
    sharp = 0
    counted = 0
    max_dihedral = 0.0
    for edge in bm.edges:
        if len(edge.link_faces) != 2:
            continue
        angle = edge.link_faces[0].normal.angle(edge.link_faces[1].normal)
        counted += 1
        max_dihedral = max(max_dihedral, angle)
        if angle >= 0.42:
            sharp += 1
    bm.free()
    terrace_frequency = 0.0 if counted == 0 else sharp / counted
    gradient_max = None
    gradient_p95 = None
    if np is not None and isinstance(obj.get("nyaninjaSdfSource"), str):
        _, field = sdf_source_field(obj)
        world = np.asarray([tuple(obj.matrix_world @ vertex.co) for vertex in obj.data.vertices], dtype=float)
        if len(world):
            step = max(1, len(world) // 256)
            sample = world[::step]
            norms = _norm(_field_gradient(field, sample, 0.0015))
            gradient_max = float(norms.max())
            gradient_p95 = float(np.percentile(norms, 95))
    passed = terrace_frequency <= 0.08 and max_dihedral <= 0.85 and (
        gradient_max is None or gradient_max <= 1.35
    )
    return {
        "status": "measured",
        "object": obj.name,
        "terraceFrequency": round(terrace_frequency, 6),
        "maxDihedral": round(max_dihedral, 6),
        "sharpEdges": sharp,
        "countedEdges": counted,
        "gradientNormMax": None if gradient_max is None else round(gradient_max, 6),
        "gradientNormP95": None if gradient_p95 is None else round(gradient_p95, 6),
        "passed": passed,
        "visualQuality": "not_run"
    }


def measure_branch_separability(obj):
    """Check that named branches occupy distinct surface regions and silhouette lobes."""
    parts = []
    for item in _fused_part_records(obj):
        points = item.get("points") if isinstance(item, dict) else None
        if not isinstance(points, list) or not points or not isinstance(points[0], (list, tuple)):
            continue
        parts.append({
            "name": str(item.get("name") or item.get("semanticId") or "part")[:63],
            "center": Vector((float(points[0][0]), float(points[0][1]), float(points[0][2])))
        })
    if obj is None or obj.type != "MESH" or len(parts) < 4:
        return {"status": "not_run", "reason": "BRANCH_PARTS_MISSING", "separated": False, "branchCount": 0}
    stem = next((part for part in parts if "stem" in part["name"].lower()), parts[0])
    branches = [part for part in parts if part["name"] != stem["name"] and "plant" not in part["name"].lower()]
    world = [obj.matrix_world @ vertex.co for vertex in obj.data.vertices]
    claims = []
    for branch in branches:
        nearest = min(world, key=lambda point: (point - branch["center"]).length)
        owner = min(parts, key=lambda part: (nearest - part["center"]).length)
        tip_radius = (nearest - stem["center"]).length
        claims.append({
            "name": branch["name"],
            "owner": owner["name"],
            "tipRadius": round(tip_radius, 4),
            "matched": owner["name"] == branch["name"]
        })
    xs = [point.x for point in world]
    ys = [point.y for point in world]
    cx = (max(xs) + min(xs)) * 0.5
    cy = (max(ys) + min(ys)) * 0.5
    bins = [0.0] * 24
    for point in world:
        angle = math.atan2(point.y - cy, point.x - cx)
        index = int((angle + math.pi) / (2.0 * math.pi) * 24.0) % 24
        radius = math.hypot(point.x - cx, point.y - cy)
        if radius > bins[index]:
            bins[index] = radius
    mean = sum(bins) / len(bins)
    lobes = 0
    for index, value in enumerate(bins):
        prev = bins[index - 1]
        nxt = bins[(index + 1) % len(bins)]
        if value >= prev and value >= nxt and value > mean * 1.04:
            lobes += 1
    separated = len(branches) >= 3 and all(item["matched"] for item in claims) and lobes >= 3
    return {
        "status": "measured",
        "object": obj.name,
        "stem": stem["name"],
        "branchCount": len(branches),
        "claims": claims,
        "silhouetteLobes": lobes,
        "separated": separated,
        "visualQuality": "not_run"
    }


def measure_form_definition(obj):
    """Measure whether named parts still read as distinct forms."""
    parts = []
    for item in _fused_part_records(obj):
        points = item.get("points") if isinstance(item, dict) else None
        if not isinstance(points, list) or not points or not isinstance(points[0], (list, tuple)) or len(points[0]) < 3:
            continue
        size = item.get("size") if isinstance(item.get("size"), list) and len(item.get("size")) == 3 else None
        parts.append({
            "name": str(item.get("name") or item.get("semanticId") or "part")[:63],
            "center": Vector((float(points[0][0]), float(points[0][1]), float(points[0][2]))),
            "size": [float(value) for value in size] if size else None
        })
    if obj is None or obj.type != "MESH" or not obj.data.vertices:
        return {"status": "not_run", "reason": "FORM_MESH_MISSING"}
    world = [obj.matrix_world @ vertex.co for vertex in obj.data.vertices]
    prominences = []
    for part in parts:
        reach = max(0.22, (max(part["size"]) * 0.7) if part["size"] else 0.22)
        nearby = [point for point in world if (point - part["center"]).length <= reach]
        radius = max(((point - part["center"]).length for point in nearby), default=0.0)
        extent = None
        if part["size"]:
            extent = max(part["size"])
        prominences.append({
            "name": part["name"],
            "radius": round(radius, 4),
            "extent": None if extent is None else round(extent, 4)
        })
    concavities = []
    for index, left in enumerate(parts):
        for right in parts[index + 1:]:
            axis = right["center"] - left["center"]
            span = axis.length
            if span < 0.05 or span > 0.95:
                continue
            direction = axis / span
            neck = _section_radius(world, left["center"] + direction * (span * 0.5), direction, max(span * 0.08, 0.02))
            left_r = next((item["radius"] for item in prominences if item["name"] == left["name"]), 0.0)
            right_r = next((item["radius"] for item in prominences if item["name"] == right["name"]), 0.0)
            if neck is None:
                continue
            concavities.append({
                "a": left["name"],
                "b": right["name"],
                "depth": round(max(left_r, right_r) - neck, 4)
            })
    mesh = obj.data
    bm = bmesh.new()
    bm.from_mesh(mesh)
    bm.normal_update()
    raw_scores = []
    edge_angles = {}
    for edge in bm.edges:
        if len(edge.link_faces) != 2:
            continue
        angle = edge.link_faces[0].normal.angle(edge.link_faces[1].normal)
        edge_angles[edge.index] = angle
        raw_scores.append(angle)
    smoothed = []
    for edge in bm.edges:
        if edge.index not in edge_angles:
            continue
        neighborhood = []
        for vertex in edge.verts:
            for linked in vertex.link_edges:
                if linked.index in edge_angles:
                    neighborhood.append(edge_angles[linked.index])
        if neighborhood:
            smoothed.append(sum(neighborhood) / len(neighborhood))
    bm.free()
    if not raw_scores:
        raw_scores = [0.0]
    if not smoothed:
        smoothed = [0.0]
    raw_mean = sum(raw_scores) / len(raw_scores)
    raw_variance = sum((score - raw_mean) ** 2 for score in raw_scores) / len(raw_scores)
    mean = sum(smoothed) / len(smoothed)
    coarse_variance = sum((score - mean) ** 2 for score in smoothed) / len(smoothed)
    high_frequency = 0.0
    if len(raw_scores) == len(smoothed):
        high_frequency = sum(abs(raw - coarse) for raw, coarse in zip(raw_scores, smoothed)) / len(raw_scores)
    variance = (coarse_variance ** 0.5) / (1.0 + 16.0 * high_frequency)
    variance = variance ** 2
    xs = [point.x for point in world]
    ys = [point.y for point in world]
    asymmetry = abs((max(xs) + min(xs)) / 2) + abs((max(ys) + min(ys)) / 2)
    cx = (max(xs) + min(xs)) * 0.5
    cy = (max(ys) + min(ys)) * 0.5
    bins = [0.0] * 16
    for point in world:
        angle = math.atan2(point.y - cy, point.x - cx)
        index = int((angle + math.pi) / (2.0 * math.pi) * 16.0) % 16
        radius = math.hypot(point.x - cx, point.y - cy)
        if radius > bins[index]:
            bins[index] = radius
    silhouette_mean = sum(bins) / len(bins)
    silhouette_var = sum((value - silhouette_mean) ** 2 for value in bins) / len(bins)
    silhouette_total = sum(bins) or 1.0
    silhouette_information = 0.0
    for value in bins:
        share = value / silhouette_total
        if share > 1e-12:
            silhouette_information -= share * math.log(share, 2)
    source_primitives = []
    stored = obj.get("nyaninjaSdfSource")
    if isinstance(stored, str) and stored:
        try:
            source_primitives = json.loads(stored).get("primitives") or []
        except json.JSONDecodeError:
            source_primitives = []
    body_center = parts[0]["center"] if parts else Vector((0.0, 0.0, 0.0))
    eccentricities = []
    fidelities = []
    variations = []
    for part in parts:
        primitive = next((item for item in source_primitives if item.get("name") == part["name"] and item.get("kind") == "sweep"), None)
        if primitive is None:
            sweeps = [item for item in source_primitives if item.get("kind") == "sweep"]
            if len(sweeps) == len(parts):
                primitive = sweeps[parts.index(part)]
        if part["size"]:
            axis_index = max(range(3), key=lambda index: part["size"][index])
            axis = Vector((0.0, 0.0, 0.0))
            axis[axis_index] = 1.0
        else:
            axis = part["center"] - body_center
            if axis.length < 1e-6:
                axis = Vector((0.0, 0.0, 1.0))
            else:
                axis.normalize()
        helper = Vector((0.0, 0.0, 1.0)) if abs(axis.z) < 0.9 else Vector((1.0, 0.0, 0.0))
        normal = axis.cross(helper).normalized()
        binormal = axis.cross(normal).normalized()
        stations = [part["center"]]
        authored = []
        if primitive is not None:
            sampled = sample_sweep_curve(primitive, samples=8)
            stations = [sample["position"] for sample in sampled[1:-1]] or stations
            authored = [sample["eccentricity"] for sample in sampled[1:-1]]
            tangent = sampled[min(len(sampled) - 1, len(sampled) // 2)]["position"] - sampled[0]["position"]
            if tangent.length > 1e-6:
                axis = tangent.normalized()
                helper = Vector((0.0, 0.0, 1.0)) if abs(axis.z) < 0.9 else Vector((1.0, 0.0, 0.0))
                normal = axis.cross(helper).normalized()
                binormal = axis.cross(normal).normalized()
        elif part["size"]:
            ordered = sorted(part["size"])
            authored = [max(ordered[1] / max(ordered[0], 1e-6), 1.0)]
        measured_ecc = []
        measured_radius = []
        for station in stations:
            supports = []
            for direction in (normal, binormal, -normal, -binormal):
                best = 0.0
                for point in world:
                    offset = point - station
                    if abs(offset.dot(axis)) > 0.03:
                        continue
                    owner = min(parts, key=lambda other: (point - other["center"]).length)
                    if owner["name"] != part["name"]:
                        continue
                    reach = (max(part["size"]) * 0.55) if part["size"] else 0.16
                    if primitive is not None:
                        reach = max(reach, max(primitive.get("radii") or [0.08]) * max(primitive.get("eccentricities") or [1.0]) * 1.35)
                    if offset.length > reach:
                        continue
                    best = max(best, offset.dot(direction))
                supports.append(best)
            major = max(supports)
            minor = min(value for value in supports if value > 1e-6) if any(value > 1e-6 for value in supports) else 0.0
            if minor <= 1e-6:
                continue
            measured_ecc.append(major / minor)
            measured_radius.append(0.5 * (major + minor))
        eccentricity = sum(measured_ecc) / len(measured_ecc) if measured_ecc else 1.0
        authored_ecc = sum(authored) / len(authored) if authored else 1.0
        fidelity = 1.0 / (1.0 + abs(eccentricity - authored_ecc))
        variation = (max(measured_radius) - min(measured_radius)) if len(measured_radius) >= 2 else 0.0
        eccentricities.append({
            "name": part["name"],
            "eccentricity": round(eccentricity, 4),
            "authoredEccentricity": round(authored_ecc, 4),
            "fidelity": round(fidelity, 4),
            "variation": round(variation, 4)
        })
        fidelities.append(fidelity)
        variations.append(variation)
    ecc_values = [item["eccentricity"] for item in eccentricities]
    depths = [item["depth"] for item in concavities]
    return {
        "status": "measured",
        "object": obj.name,
        "prominences": prominences,
        "concavities": concavities,
        "meanConcavity": None if not depths else round(sum(depths) / len(depths), 4),
        "minConcavity": None if not depths else round(min(depths), 4),
        "curvatureContrast": round(variance ** 0.5, 6),
        "curvatureContrastRaw": round(raw_variance ** 0.5, 6),
        "silhouetteContrast": round(silhouette_var ** 0.5, 6),
        "silhouetteInformation": round(silhouette_information, 6),
        "sectionEccentricities": eccentricities,
        "sectionFidelity": None if not fidelities else round(sum(fidelities) / len(fidelities), 4),
        "sectionVariation": None if not variations else round(sum(variations) / len(variations), 4),
        "sectionEccentricityRange": None if not ecc_values else round(max(ecc_values) - min(ecc_values), 4),
        "meanSectionEccentricity": None if not ecc_values else round(sum(ecc_values) / len(ecc_values), 4),
        "maxSectionEccentricity": None if not ecc_values else round(max(ecc_values), 4),
        "meanCurvature": round(mean, 6),
        "asymmetry": round(asymmetry, 4),
        "asymmetric": asymmetry >= 0.012,
        "vertices": len(world),
        "visualQuality": "not_run"
    }
