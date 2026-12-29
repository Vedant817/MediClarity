"""Rebuild the three Z-Anatomy derivatives. See ATTRIBUTION.md for source and license."""
import hashlib
from pathlib import Path
import sys
import tempfile
import zipfile

import bpy
from mathutils import Matrix, Vector

OUT = Path(__file__).resolve().parents[2] / "output/atlas-review"
SHA256 = "e029688545627bd0214b269e1063143abb580aad72b2c2445d6d8a9a0d9da736"
CREDIT = ("Z-Anatomy (Kousaku Okubo, Gauthier Kervyn), derived from BodyParts3D, "
          "© The Database Center for Life Science. Adapted by MediClarity, "
          "CC BY-SA 4.0 https://creativecommons.org/licenses/by-sa/4.0/")

# Each row preserves a whole named source object in its original spatial frame.
MODELS = {
    "stomach": {
        "Stomach": "c45350",
        "Mucosa of stomach": "ed9180",
    },
    "thyroid": {
        "Thyroid gland": "c04a43",
        "Thyroid cartilage": "85afba",
        "Cricoid cartilage": "a3c6ce",
    },
    "nose-sinus": {
        "Mucosa of nasal cavity": "cb6058",
        "Nasal septal cartilage": "96bfce",
        "Sinus of frontal bone": "d68848",
        "Sinus of sphenoid bone": "43899c",
        **{f"{group} cells of ethmoid bone.{side}": "649e97"
           for group in ("Anterior", "Middle", "Posterior") for side in ("l", "r")},
        **{f"{group}.{side}": color
           for group, color in (("Nasal bone", "eed4ae"), ("Major alar cartilage", "94bfce"),
                                ("Lateral process of nasal septal cartilage", "94bfce"))
           for side in ("l", "r")},
    },
}


def extract(blend):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.context.preferences.filepaths.use_scripts_auto_execute = False
    with bpy.data.libraries.load(str(blend), link=False) as (_, library):
        library.objects = [name for model in MODELS.values() for name in model]
    for obj in library.objects:
        assert obj and obj.type == "MESH"
        bpy.context.collection.objects.link(obj)
    graph = bpy.context.evaluated_depsgraph_get()
    for slug, names in MODELS.items():
        targets = []
        bpy.ops.object.select_all(action="DESELECT")
        for name, color in names.items():
            source = bpy.data.objects[name].evaluated_get(graph)
            mesh = bpy.data.meshes.new_from_object(source, depsgraph=graph)
            assert len(mesh.polygons), name
            mesh.transform(source.matrix_world)
            if source.matrix_world.is_negative:
                mesh.flip_normals()
            mesh.materials.clear()
            mat = bpy.data.materials.new(name)
            rgb = [int(color[i:i+2], 16) / 255 for i in (0, 2, 4)]
            mat.diffuse_color = [c ** 2.2 for c in rgb] + [1]
            mesh.materials.append(mat)
            for face in mesh.polygons:
                face.material_index = 0
                face.use_smooth = True
            obj = bpy.data.objects.new("ZA_" + name.replace(" ", "_").replace(".", "_"), mesh)
            bpy.context.collection.objects.link(obj)
            targets.append(obj)
            obj.select_set(True)
            print(obj.name, len(mesh.polygons), flush=True)
        # Recenter all structures together, retaining proportions and laterality.
        axes = list(zip(*(v.co for obj in targets for v in obj.data.vertices)))
        center = Vector([(min(axis) + max(axis)) / 2 for axis in axes])
        for obj in targets:
            obj.data.transform(Matrix.Translation(-center))
        bpy.context.view_layer.update()
        result = bpy.ops.export_scene.gltf(
            filepath=str(OUT / f"{slug}.glb"), export_format="GLB",
            use_selection=True, export_copyright=CREDIT, export_animations=False,
            export_texcoords=False, export_skins=False, export_morph=False,
            export_cameras=False, export_lights=False, export_extras=False,
        )
        assert result == {"FINISHED"}


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    archive = Path(sys.argv[1])
    if hashlib.sha256(archive.read_bytes()).hexdigest() != SHA256:
        raise ValueError("Unexpected archive. See pinned version in ATTRIBUTION.md")
    with tempfile.TemporaryDirectory() as folder, zipfile.ZipFile(archive) as source:
        extract(Path(source.extract("Z-Anatomy/Startup.blend", folder)))
