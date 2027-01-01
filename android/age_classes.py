"""The table of approved age classes (reviewed-age-classes.json) as Home carries it (AWAI-181)."""
import json


def shipped(text):
    """What Home reads, and for each row yes or no. Where and why the owner approved a class stays in the repository."""
    table = json.loads(text)
    return json.dumps({'schema': table['schema'], 'classes': [
        {**{k: row[k] for k in ('package', 'signerSha256', 'minimum', 'region')}, 'approved': str(row['approval'] or '').startswith('https://')} for row in table['classes']]})
