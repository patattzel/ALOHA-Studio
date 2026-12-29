"""Export simple application tables from a trusted local SQLite file.

Default is schema only. Only use --with-sample-rows on a synthetic fixture.
"""
import argparse
import json
import pathlib
import re
import sqlite3

def export(db, names, rows):
    def check(name):
        if not re.fullmatch(r"[a-zA-Z][a-zA-Z0-9_]{0,62}",name) or re.search(
                r"^(?:aloha_|sqlite_|oid$|rowid$)|password|credential|secret|token|api_key",name,re.I):
            raise ValueError("Reserved or unsupported name")
        return name

    result = []
    count = 0
    db.execute("PRAGMA trusted_schema=OFF")
    db.execute("BEGIN")
    for name in names:
        check(name)
        meta = db.execute("SELECT sql FROM sqlite_schema WHERE type='table' AND name=?", (name,)).fetchone()
        if not meta or re.search(r"\b(?:VIRTUAL|CHECK|AUTOINCREMENT|COLLATE|WITHOUT|STRICT|DEFAULT|UNIQUE|GENERATED)\b",meta[0],re.I):
            raise ValueError("Unsupported table or constraints in "+name)
        if db.execute("SELECT 1 FROM sqlite_schema WHERE tbl_name=? AND type IN ('trigger','index') AND sql IS NOT NULL",(name,)).fetchone():
            raise ValueError("Review triggers and indexes before exporting "+name)
        cols = []
        for _,field,kind,required,default,pk,hidden in db.execute('PRAGMA table_xinfo("'+name+'")'):
            if hidden or kind not in ("INTEGER","REAL","TEXT") or default is not None:
                raise ValueError("Unsupported column on "+name)
            cols.append({"name":check(field),"type":kind,"required":bool(required),"key":bool(pk)})
        if sum(c["key"] for c in cols)!=1:
            raise ValueError("One primary key required in "+name)
        for _,seq,parent,field,target,on_update,on_delete,_ in db.execute('PRAGMA foreign_key_list("'+name+'")'):
            if parent not in names or seq or on_update!="NO ACTION" or on_delete!="NO ACTION":
                raise ValueError("Unsupported foreign key")
            if target and not db.execute("SELECT 1 FROM pragma_table_info(?) WHERE name=? AND pk=1",(parent,target)).fetchone():
                raise ValueError("Only primary key references supported")
            next(c for c in cols if c["name"]==field)["references"]=check(parent)
        table = {"name":name,"columns":cols}
        if rows:
            table["rows"]=[]
            for row in db.execute('SELECT * FROM "' + name + '" LIMIT 5001'):
                count+=1
                if count>5000:
                    raise ValueError("Maximum 5000 rows")
                table["rows"].append([None if re.search(r"(?:^|_)session_id$",c["name"],re.I) else v for c,v in zip(cols,row)])
        result.append(table)
    return {"version":1,"tables":result}

if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("database",type=pathlib.Path)
    parser.add_argument("tables",nargs="+")
    parser.add_argument("--with-sample-rows",action="store_true")
    a=parser.parse_args()
    with sqlite3.connect(a.database.resolve().as_uri()+"?mode=ro",uri=True) as database:
        print(json.dumps(export(database,a.tables,a.with_sample_rows),ensure_ascii=False,allow_nan=False,indent=2))
